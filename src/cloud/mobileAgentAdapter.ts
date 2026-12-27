import type { AccountServiceEntry } from '../mcp/accountServiceRegistry';

export interface MobileAgentAdapter {
  readonly models: boolean;
  readonly memory: boolean;
  readonly attachments: boolean;
  readonly maxImages: number;
  /** Combined image budget per message. The upload transport also checks each file. */
  readonly maxFileBytes: number;
}

export function mobileAgentKey({ definition }: AccountServiceEntry): string {
  const { appId, serviceId, resource } = definition;
  return JSON.stringify([appId, serviceId, resource]);
}

/** Only the installed conversation adapter knows these routes and scope. */
export function resolveMobileAdapter({
  definition,
}: AccountServiceEntry): MobileAgentAdapter | null {
  const { protocol, resource, scopes, targets, type, serviceId } = definition;
  if (
    !targets?.includes('mobile') ||
    protocol.version !== '1' ||
    scopes.length !== 1 ||
    scopes[0] !== 'conversation'
  ) return null;

  // Retire HTTP once the inventoried deployments and their clients have migrated.
  const legacy =
    type === 'http' && protocol.name === 'http' && serviceId === 'conversation';
  if (!legacy && !(type === 'agent' && protocol.name === 'conversation')) {
    return null;
  }

  try {
    const url = new URL(resource);
    if (
      url.protocol !== 'https:' ||
      !url.hostname ||
      resource !== `${url.origin}/v1` ||
      protocol.endpoint !== `${resource}/conversations`
    ) return null;
  } catch {
    return null;
  }

  // Capability descriptions never become request URLs. New deployments must
  // advertise the methods required by the corresponding native controls.
  const supports = (method: string, path: string) =>
    definition.capabilities?.some(capability =>
      capability.endpoints?.some(route => route.method === method && route.path === path),
    ) ?? false;
  const attachments = legacy ||
    supports('POST', '/v1/conversations/:conversationId/attachments');
  return {
    models: legacy || (supports('GET', '/v1/models') &&
      supports('PATCH', '/v1/conversations/:conversationId')),
    memory: legacy || (supports('GET', '/v1/memory') &&
      supports('DELETE', '/v1/memory/:memoryId')),
    attachments,
    maxImages: attachments ? 4 : 0,
    maxFileBytes: attachments ? 16 * 1024 * 1024 : 0,
  };
}

// Display and grant revisions may advance while the same adapter is in use.
export function matchesMobileAgentBinding(expected: AccountServiceEntry, current: AccountServiceEntry): boolean {
  if (mobileAgentKey(current) !== mobileAgentKey(expected) ||
      current.definition.projectId !== expected.definition.projectId ||
      current.definition.protocol.name !== expected.definition.protocol.name) return false;
  const before = resolveMobileAdapter(expected);
  const after = resolveMobileAdapter(current);
  return before !== null && after !== null &&
    before.models === after.models &&
    before.memory === after.memory &&
    before.attachments === after.attachments;
}
