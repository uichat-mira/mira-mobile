import { assessMcpAnnotations, parseMcpAnnotations, type ToolRiskLevel } from './mcpToolRisk';

describe('MOB-122 deterministic MCP risk', () => {
  const flags = [false, true] as const;
  const variants = [undefined, ...flags] as const;
  const combinations = variants.flatMap(readOnlyHint =>
    variants.flatMap(destructiveHint => variants.flatMap(idempotentHint =>
      variants.map(openWorldHint => ({
        readOnlyHint, destructiveHint, idempotentHint, openWorldHint,
      })),
    )),
  );

  it.each(combinations)('rates complete and partial boolean declarations %j', hints => {
    // JSON removes absent fields as they would be absent on the wire.
    const evidence = parseMcpAnnotations(JSON.parse(JSON.stringify(hints)));
    const expected: ToolRiskLevel = hints.readOnlyHint === true ? 'low'
      : hints.readOnlyHint === undefined ? 'unknown'
      : hints.destructiveHint === true || hints.openWorldHint === true ? 'high'
      : hints.destructiveHint === false && hints.openWorldHint === false ? 'medium'
      : 'unknown';
    expect(assessMcpAnnotations(evidence, true).level).toBe(expected);
    expect(assessMcpAnnotations(evidence, false).level).toBe('unknown');
    expect(assessMcpAnnotations(evidence, true)).toEqual(assessMcpAnnotations(evidence, true));
  });

  it.each([null, [], true, 'readonly', 1, { readOnlyHint: 'true' },
    { readOnlyHint: true, destructiveHint: 0 },
    { readOnlyHint: true, idempotentHint: null },
    { readOnlyHint: true, openWorldHint: 'false' }])('isolates malformed annotations %j', raw => {
    const evidence = parseMcpAnnotations(raw);
    expect(assessMcpAnnotations(evidence, true)).toMatchObject({ level: 'unknown', reason: 'invalid-annotations' });
  });

  it('preserves explicit false, absence and unrelated extension handling', () => {
    expect(parseMcpAnnotations(undefined)).toBeUndefined();
    expect(parseMcpAnnotations({ title: 'display', readOnlyHint: false, arbitraryRisk: 'low' })).toEqual({
      hints: { readOnlyHint: false }, invalidFields: [],
    });
    expect(assessMcpAnnotations(undefined, true).reason).toBe('missing-annotations');
    expect(assessMcpAnnotations(parseMcpAnnotations({}), true).reason).toBe('missing-read-only');
  });

  // Source-pinned declaration samples; the trust flag is hypothetical, not a
  // production trust grant. See docs/engineering/mcp-tool-risk.md.
  const samples: Array<[string, boolean, boolean, boolean | undefined, boolean, ToolRiskLevel]> = [
    ['Who-You READ_ONLY', true, false, true, false, 'low'],
    ['Who-You WRITE_CREATE', false, false, false, false, 'medium'],
    ['Who-You WRITE_DISCARD', false, true, true, false, 'high'],
    ['Who-You SEND', false, true, true, true, 'high'],
    ['Desktop none', true, false, false, false, 'low'],
    ['Desktop local-write', false, true, false, false, 'high'],
    ['Desktop network', false, false, false, true, 'high'],
    ['Desktop process', false, true, false, true, 'high'],
    ['MCP Fetch fetch', true, false, true, true, 'low'],
    ['Filesystem read_text_file', true, false, true, false, 'low'],
    ['Filesystem append_file', false, false, false, false, 'medium'],
    ['Filesystem write_file', false, true, true, false, 'high'],
    ['Playwright browser_navigate', false, true, undefined, true, 'high'],
    ['Playwright browser_snapshot', true, false, undefined, true, 'low'],
    ['Supabase list_tables', true, false, true, false, 'low'],
    ['Supabase execute_sql', false, true, false, true, 'high'],
  ];
  it.each(samples)('rates source sample %s', (_name, readOnlyHint, destructiveHint, idempotentHint, openWorldHint, level) => {
    const evidence = parseMcpAnnotations({
      readOnlyHint, destructiveHint, openWorldHint,
      ...(idempotentHint !== undefined ? { idempotentHint } : {}),
    });
    expect(assessMcpAnnotations(evidence, true).level).toBe(level);
    expect(assessMcpAnnotations(evidence, false).level).toBe('unknown');
  });
});
