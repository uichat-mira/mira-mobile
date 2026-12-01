import {
  ToolGatewayError,
  type ToolManifest,
  type ToolServiceDescriptor,
  type ToolSensitiveResultPolicy,
} from './toolGatewayClient';

// Generic client-side data-disclosure boundary.
//
// This is intentionally separate from tool governance: a service authorizes a
// call, while this layer only decides whether its private result may be handed
// to a model or persistent memory. Policies come from a trusted adapter for a
// real service instance; model text and result content can never create one.

const nonEmpty = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;

const invalid = (message: string): never => {
  throw new ToolGatewayError('TOOL_DISCLOSURE_POLICY_INVALID', message);
};

export const isSensitiveResultPolicy = (
  value: unknown,
): value is ToolSensitiveResultPolicy => {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return nonEmpty(record.serviceId, 200) &&
    nonEmpty(record.toolName, 160) &&
    nonEmpty(record.kind, 80);
};

/** Stable identity for one protected result; aliases never participate. */
export const sensitiveResultIdentity = (
  policy: ToolSensitiveResultPolicy,
): string => JSON.stringify([policy.serviceId, policy.toolName]);

export const validateSensitiveResultPolicy = (
  manifest: ToolManifest,
): ToolSensitiveResultPolicy | null => {
  if (manifest.sensitiveResult === undefined) return null;
  if (!isSensitiveResultPolicy(manifest.sensitiveResult)) {
    return invalid(
      `Tool ${manifest.name} carries an invalid data disclosure policy`,
    );
  }
  return manifest.sensitiveResult;
};

/**
 * Validates every trusted declaration attached to the run's real schemas.
 *
 * A malformed policy, an unknown service identity, or a service that does not
 * declare the visible tool fails closed before the model sees the toolset.
 * Absence of a policy is not inferred from names or payloads: only a trusted
 * adapter can declare that its own result is private.
 */
export const validateSensitiveResultPolicies = (
  manifests: readonly ToolManifest[],
  services: readonly ToolServiceDescriptor[] = [],
): void => {
  const byServiceId = new Map(services.map(service => [service.id, service]));
  const claimed = new Map<string, string>();
  for (const manifest of manifests) {
    const policy = validateSensitiveResultPolicy(manifest);
    if (!policy) continue;
    if (services.length > 0) {
      const service = byServiceId.get(policy.serviceId);
      if (!service) {
        throw new ToolGatewayError(
          'TOOL_DISCLOSURE_POLICY_INVALID',
          `Tool ${manifest.name} claims disclosure ownership of an unknown service`,
        );
      }
      if (!service.toolNames.includes(manifest.name)) {
        invalid(
          `Service ${policy.serviceId} does not declare the protected tool ${manifest.name}`,
        );
      }
    }
    const identity = sensitiveResultIdentity(policy);
    const existing = claimed.get(identity);
    if (existing !== undefined) {
      invalid(
        `Disclosure policy for ${policy.serviceId}/${policy.toolName} is reused by ${existing} and ${manifest.name}`,
      );
    }
    claimed.set(identity, manifest.name);
  }
};
