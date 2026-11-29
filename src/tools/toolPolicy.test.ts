import { limitToolResult } from './toolPolicy';

describe('tool policy', () => {
  it('limits oversized tool results', () => {
    expect(limitToolResult('abcdef', 3)).toBe('abc');
  });
});
