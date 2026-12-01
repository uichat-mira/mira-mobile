import {
  ToolApprovalRequiredError,
  ToolGatewayError,
  type ToolApprovalRequest,
  type ToolManifest,
  type ToolServiceDescriptor,
} from './toolGatewayClient';
import {
  sensitiveResultIdentity,
  validateSensitiveResultPolicies,
} from './dataDisclosure';
import { LocalToolGatewayClient } from './localToolGatewayClient';
import { McpServiceToolGateway } from './mcpServiceToolGateway';

const policy = (serviceId: string, toolName = 'lookup') => ({
  serviceId,
  toolName,
  kind: 'synthetic',
});

const manifestFor = (serviceId: string): ToolManifest => ({
  name: 'lookup',
  description: 'A synthetic sensitive lookup',
  parameters: { type: 'object', properties: { query: { type: 'string' } } },
  sensitiveResult: policy(serviceId),
});

const syntheticService = (serviceId: string, alias: string) => {
  const calls: Array<{ name: string; arguments: string }> = [];
  const local = new LocalToolGatewayClient([{
    manifest: manifestFor(serviceId),
    disclosure: {
      message: `Disclose ${serviceId} lookup results to the current model.`,
      scope: 'one synthetic lookup',
    },
    call: async () => {
      calls.push({ name: serviceId, arguments: '{}' });
      return { content: `private:${serviceId}` };
    },
  }]);
  let current = true;
  const gateway = new McpServiceToolGateway({
    snapshot: {
      tools: [manifestFor(serviceId)],
      service: {
        id: serviceId,
        name: serviceId,
        toolNames: ['lookup'],
      },
      catalogRevision: `revision-${serviceId}`,
      assertCurrent: () => {
        if (!current) {
          throw new ToolGatewayError(
            'MCP_SERVICE_UNAUTHORIZED',
            `${serviceId} binding was revoked`,
          );
        }
      },
    },
    executeTool: (request, options) => local.callTool(request, options),
    resolveToolApproval: (approval, decision, options) =>
      local.resolveApproval!(approval, decision, options),
    toolAliases: new Map([['lookup', alias]]),
  });
  return { gateway, calls, setCurrent: (value: boolean) => { current = value; } };
};

const requestApproval = async (
  gateway: McpServiceToolGateway,
  name: string,
  callId: string,
  args: Record<string, unknown>,
  disclosureRecipient?: string,
): Promise<ToolApprovalRequest> => {
  try {
    await gateway.callTool(
      { callId, name, arguments: JSON.stringify(args) },
      disclosureRecipient ? { disclosureRecipient } : undefined,
    );
  } catch (error) {
    if (error instanceof ToolApprovalRequiredError) return error.approval;
    throw error;
  }
  throw new Error('Sensitive tool ran without explicit approval');
};

describe('generic sensitive-result disclosure policies', () => {
  const services: ToolServiceDescriptor[] = [
    { id: 'service-a', name: 'Service A', toolNames: ['a_lookup'] },
    { id: 'service-b', name: 'Service B', toolNames: ['b_lookup'] },
  ];
  const manifests: ToolManifest[] = [
    { ...manifestFor('service-a'), name: 'a_lookup' },
    { ...manifestFor('service-b'), name: 'b_lookup' },
  ];

  it('reuses one validation path for two independent services with the same canonical tool name', () => {
    expect(() => validateSensitiveResultPolicies(manifests, services)).not.toThrow();
    expect(manifests.map(manifest =>
      sensitiveResultIdentity(manifest.sensitiveResult!))).toEqual([
      JSON.stringify(['service-a', 'lookup']),
      JSON.stringify(['service-b', 'lookup']),
    ]);
  });

  it('rejects an unknown service and a policy reused by two visible tools', () => {
    expect(() => validateSensitiveResultPolicies(
      [{ ...manifestFor('unknown-service'), name: 'a_lookup' }],
      services,
    )).toThrow(expect.objectContaining({ code: 'TOOL_DISCLOSURE_POLICY_INVALID' }));

    expect(() => validateSensitiveResultPolicies([
      { ...manifestFor('service-a'), name: 'a_lookup' },
      { ...manifestFor('service-a'), name: 'a_lookup_alias' },
    ], services)).toThrow(expect.objectContaining({
      code: 'TOOL_DISCLOSURE_POLICY_INVALID',
    }));
  });

  it('does not execute a declared private tool with no disclosure gate', async () => {
    const call = jest.fn(async () => ({ content: 'must-not-run' }));
    const gateway = new LocalToolGatewayClient([{
      manifest: manifestFor('service-a'),
      call,
    }]);
    await expect(gateway.callTool({
      callId: 'one', name: 'lookup', arguments: '{}',
    })).rejects.toMatchObject({ code: 'TOOL_DISCLOSURE_REQUIRED' });
    expect(call).not.toHaveBeenCalled();
  });

  it('fails closed when a consent-gated local tool has no trusted policy', async () => {
    const gateway = new LocalToolGatewayClient([{
      manifest: { name: 'unclassified', parameters: { type: 'object' } },
      disclosure: { message: 'Disclose?', scope: 'one call' },
      call: async () => ({ content: 'must-not-run' }),
    }]);
    await expect(gateway.callTool({
      callId: 'one',
      name: 'unclassified',
      arguments: '{}',
    })).rejects.toMatchObject({ code: 'TOOL_DISCLOSURE_POLICY_MISSING' });
  });
});

describe('per-call approval is bound to the trusted service and canonical call', () => {
  it('does not cross permits between same-name tools of independent services', async () => {
    const a = syntheticService('service-a', 'a_lookup');
    const b = syntheticService('service-b', 'b_lookup');
    const approvalA = await requestApproval(a.gateway, 'a_lookup', 'call-a', { query: 'a' });

    expect(approvalA.name).toBe('a_lookup');
    expect(approvalA.dataDisclosure).toEqual(policy('service-a'));
    expect(approvalA.dataDisclosure?.toolName).toBe('lookup');
    expect(a.calls).toHaveLength(0);
    expect(b.calls).toHaveLength(0);

    await expect(b.gateway.resolveApproval(approvalA, 'approved'))
      .rejects.toMatchObject({ code: 'TOOL_APPROVAL_STALE' });
    expect(b.calls).toHaveLength(0);

    const result = await a.gateway.resolveApproval(approvalA, 'approved');
    expect(result).toMatchObject({
      status: 'completed',
      result: { content: 'private:service-a' },
    });
    expect(a.calls).toHaveLength(1);
  });

  it('binds the permit to the model recipient shown at approval time', async () => {
    const a = syntheticService('service-a', 'a_lookup');
    const approval = await requestApproval(
      a.gateway,
      'a_lookup',
      'call-recipient',
      { query: 'a' },
      'provider-a (provider.example.test) · model-a',
    );
    expect(approval.recipient).toBe('provider-a (provider.example.test) · model-a');

    await expect(a.gateway.resolveApproval({
      ...approval,
      recipient: 'provider-b (other.example.test) · model-b',
    }, 'approved')).rejects.toMatchObject({ code: 'TOOL_APPROVAL_STALE' });
    await expect(a.gateway.resolveApproval({
      ...approval,
      recipient: undefined,
    }, 'approved')).rejects.toMatchObject({ code: 'TOOL_APPROVAL_STALE' });
    expect(a.calls).toHaveLength(0);

    const next = await requestApproval(
      a.gateway, 'a_lookup', 'next', {}, 'provider-a',
    );
    await expect(a.gateway.resolveApproval(next, 'approved', {
      disclosureRecipient: 'provider-b',
    })).rejects.toMatchObject({ code: 'TOOL_APPROVAL_STALE' });
    expect(a.calls).toHaveLength(0);

    const valid = await requestApproval(
      a.gateway, 'a_lookup', 'valid', {}, 'provider-a',
    );
    await expect(a.gateway.resolveApproval(valid, 'approved', {
      disclosureRecipient: 'provider-a',
    })).resolves.toMatchObject({ status: 'completed' });
    expect(a.calls).toHaveLength(1);
  });

  it('rejects a rewritten service identity, call identity, expiry and revocation', async () => {
    const a = syntheticService('service-a', 'a_lookup');
    const approval = await requestApproval(a.gateway, 'a_lookup', 'call-a', { query: 'a' });

    await expect(a.gateway.resolveApproval({
      ...approval,
      dataDisclosure: policy('service-b'),
    }, 'approved')).rejects.toMatchObject({ code: 'TOOL_APPROVAL_STALE' });

    const second = await requestApproval(a.gateway, 'a_lookup', 'call-a', { query: 'a' });
    await expect(a.gateway.resolveApproval({
      ...second,
      callId: 'different-call',
    }, 'approved')).rejects.toMatchObject({ code: 'TOOL_APPROVAL_STALE' });

    const third = await requestApproval(a.gateway, 'a_lookup', 'call-a', { query: 'a' });
    const now = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 6 * 60_000);
    try {
      await expect(a.gateway.resolveApproval(third, 'approved'))
        .rejects.toMatchObject({ code: 'TOOL_APPROVAL_STALE' });
    } finally {
      clock.mockRestore();
    }

    const fourth = await requestApproval(a.gateway, 'a_lookup', 'call-a', { query: 'a' });
    a.setCurrent(false);
    await expect(a.gateway.resolveApproval(fourth, 'approved'))
      .rejects.toMatchObject({ code: 'MCP_SERVICE_UNAUTHORIZED' });
    a.setCurrent(true);

    const fifth = await requestApproval(a.gateway, 'a_lookup', 'call-a', { query: 'a' });
    await expect(a.gateway.resolveApproval(fifth, 'rejected'))
      .resolves.toEqual({ status: 'rejected' });
    expect(a.calls).toHaveLength(0);
  });
});
