import type { RuntimeEvent } from './conversationRuntime';
import { abortError, isDegradableToolChannelError } from './piAgentErrors';
import {
  ToolGatewayError, TOOL_DISCLOSURE_TOOL,
  type ToolCallResult, type ToolGatewayClient, type ToolManifest,
  type ToolDiscoveryHostCandidate, type ToolServiceDescriptor,
} from '../tools/toolGatewayClient';
import {
  mergeDisclosedTools, parseToolDisclosureArguments, resolveToolDisclosureTarget,
  toolDisclosureManifest, toolServiceContext, validateToolServiceCatalog,
} from '../tools/toolDisclosure';
import { validateSensitiveResultPolicies } from '../tools/dataDisclosure';

/** A per-run projection of the gateway's trusted catalog. Never grants execution authority. */
export const discoverPiToolCatalog = async (
  gateway: ToolGatewayClient,
  onUnavailable: 'fail' | 'continue-without-tools' = 'fail',
  discoverySignal?: AbortSignal,
) => {
  let manifests: readonly ToolManifest[];
  let hostCandidates: readonly ToolDiscoveryHostCandidate[] = [];
  let notices: RuntimeEvent[] = [];
  let services: readonly ToolServiceDescriptor[] = [];
  let catalogRevision: string | undefined;
  const discover = <T>(operation: () => Promise<T>): Promise<T> => {
    if (discoverySignal?.aborted) return Promise.reject(abortError());
    if (!discoverySignal) return operation();
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(abortError());
      discoverySignal.addEventListener('abort', onAbort, { once: true });
      Promise.resolve().then(() => {
        if (discoverySignal.aborted) throw abortError();
        return operation();
      }).then(resolve, reject).finally(() => discoverySignal.removeEventListener('abort', onAbort));
    });
  };
  try {
    const discoverTools = gateway.discoverTools?.bind(gateway);
    if (discoverTools) {
      const discovery = await discover(() => discoverTools(discoverySignal));
      manifests = discovery.tools;
      hostCandidates = discovery.hostCandidates ?? [];
      services = discovery.services ?? [];
      catalogRevision = discovery.catalogRevision;
      notices = discovery.notices.map((notice) => ({
        type: 'notice',
        code: notice.code,
      }));
    } else {
      manifests = await discover(() => gateway.listTools(discoverySignal));
    }
  } catch (error) {
    if (discoverySignal?.aborted || onUnavailable !== 'continue-without-tools' || !isDegradableToolChannelError(error)) {
      throw error;
    }
    manifests = [];
    notices = [{ type: 'notice', code: 'tool-channel-unavailable' }];
  }
  if (discoverySignal?.aborted) throw abortError();
  // Derive and validate the entire candidate before replacing the run snapshot.
  const buildSnapshot = (
    items: readonly ToolManifest[],
    nextServices: readonly ToolServiceDescriptor[],
    revision?: string,
  ) => {
    if (items.some(item => item.name === TOOL_DISCLOSURE_TOOL)) {
      throw new ToolGatewayError(
        'TOOL_NAME_COLLISION',
        'A service tool collides with the Mobile disclosure entry',
      );
    }
    if (nextServices.length > 0) {
      validateToolServiceCatalog(nextServices, items);
    }
    validateSensitiveResultPolicies(items, nextServices);
    const visible = new Set(items.map(item => item.name));
    const hasDeferred = nextServices.some(service =>
      service.toolNames.some(name => !visible.has(name)));
    if (hasDeferred && !gateway.discloseTools) {
      throw new ToolGatewayError(
        'TOOL_DISCLOSURE_UNSUPPORTED',
        'The tool service declares schemas but the gateway cannot disclose them',
      );
    }
    return {
      manifests: hasDeferred ? [...items, toolDisclosureManifest(nextServices)] : items,
      services: nextServices,
      catalogRevision: revision,
      serviceContext: nextServices.length > 0 ? toolServiceContext(nextServices) : null,
    };
  };

  let snapshot = buildSnapshot(manifests, services, catalogRevision);
  const executeDisclosure = async (
    params: unknown,
    signal?: AbortSignal,
  ): Promise<ToolCallResult> => {
    const atDisclosure = snapshot;
    const { manifests: current, services: currentServices, catalogRevision: revision } = atDisclosure;
    const disclose = gateway.discloseTools;
    if (!disclose) {
      throw new ToolGatewayError(
        'TOOL_DISCLOSURE_UNSUPPORTED',
        'The active tool gateway does not support schema disclosure',
      );
    }
    const args = parseToolDisclosureArguments(params);
    const target = resolveToolDisclosureTarget(currentServices, args);
    // Schema visibility is a model decision over the trusted catalog.
    // Disclosure never grants execution authority or approves a call;
    // the gateway revalidates and the service approval still applies.
    const disclosure = await disclose.call(gateway, {
      serviceId: target.serviceId,
      ...(target.capabilityId ? { capabilityId: target.capabilityId } : {}),
      toolNames: target.toolNames,
      ...(revision !== undefined ? { catalogRevision: revision } : {}),
    }, { signal });
    if (signal?.aborted) throw abortError();
    if (snapshot !== atDisclosure) {
      throw new ToolGatewayError('TOOL_DISCLOSURE_STALE', 'The trusted tool catalog changed during schema disclosure');
    }
    if (revision !== undefined &&
        disclosure.catalogRevision !== undefined &&
        disclosure.catalogRevision !== revision) {
      throw new ToolGatewayError(
        'TOOL_DISCLOSURE_STALE',
        'The trusted tool catalog changed during schema disclosure',
      );
    }
    validateSensitiveResultPolicies(disclosure.tools, currentServices);
    const merged = mergeDisclosedTools({
      current: current.filter(item => item.name !== TOOL_DISCLOSURE_TOOL),
      services: currentServices,
      target,
      incoming: disclosure.tools,
    });
    return {
      content: disclosure.tools.length > 0
        ? `已披露 ${disclosure.tools.length} 个工具定义：` +
          `${disclosure.tools.map(tool => tool.name).join(', ')}。` +
          '披露只改变本 run 可见的 Schema，实际调用仍检查授权与审批。'
        : '所需工具定义已在本次运行中可用；披露不改变授权与审批。',
      refreshedTools: merged,
      refreshedServices: currentServices,
      ...(disclosure.catalogRevision !== undefined
        ? { refreshedCatalogRevision: disclosure.catalogRevision }
        : {}),
    };
  };

  const applyRefresh = (result: ToolCallResult): void => {
    if (result.refreshedTools) {
      // Only trusted gateway metadata, never arbitrary result content, can
      // replace the current catalog. Failure leaves every field unchanged.
      snapshot = buildSnapshot(
        result.refreshedTools,
        result.refreshedServices ?? snapshot.services,
        result.refreshedCatalogRevision ?? snapshot.catalogRevision,
      );
    }
  };
  return {
    get manifests() { return snapshot.manifests; },
    hostCandidates,
    notices,
    get serviceContext() { return snapshot.serviceContext; },
    executeDisclosure,
    applyRefresh,
  };
};
