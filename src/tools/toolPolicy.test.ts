import { limitToolResult, ToolPolicyError, validateToolCall } from './toolPolicy';

const manifest = [{ name: 'search', parameters: { type: 'object' } }];

describe('tool policy', () => {
  it('allows a manifest tool with object arguments', () => {
    expect(validateToolCall(manifest, { callId: '1', name: 'search', arguments: '{}' })).toEqual(manifest[0]);
  });

  it('rejects unknown tools and malformed arguments', () => {
    expect(() => validateToolCall(manifest, { callId: '1', name: 'shell', arguments: '{}' })).toThrow(ToolPolicyError);
    expect(() => validateToolCall(manifest, { callId: '1', name: 'search', arguments: '[]' })).toThrow(ToolPolicyError);
  });

  it('preserves complete results and explicitly bounds incomplete JSON previews in UTF-8', () => {
    const small = JSON.stringify({ structuredContent: { nextCursor: 'cursor' } });
    expect(limitToolResult(small, 512)).toBe(small);
    const large = JSON.stringify({ content: '中😀"\\'.repeat(2000), structuredContent: { nextCursor: 'cursor-2' } });
    const bounded = limitToolResult(large, 512);
    expect(Buffer.byteLength(bounded, 'utf8')).toBeLessThanOrEqual(512);
    const envelope = JSON.parse(bounded);
    expect(envelope.truncated).toBe(true);
    expect(envelope.message).toContain('do not advance pagination');
    expect(envelope.preview.length).toBeGreaterThan(0);
    expect(envelope.structuredContent).toBeUndefined();
    expect(large.startsWith(envelope.preview)).toBe(true);
  });

  it('limits oversized tool results', () => {
    expect(limitToolResult('abcdef', 3)).toBe('…');
  });
});
