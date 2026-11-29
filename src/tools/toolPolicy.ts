export const DEFAULT_MAX_TOOL_RESULT_BYTES = 32_000;

// Count Unicode code points without relying on a platform TextEncoder.
const utf8Length = (value: string): number => {
  let bytes = 0;
  for (const character of value) {
    const cp = character.codePointAt(0) ?? 0;
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return bytes;
};

export const limitToolResult = (
  content: string,
  maxBytes = DEFAULT_MAX_TOOL_RESULT_BYTES,
): string => {
  if (maxBytes <= 0) return '';
  if (utf8Length(content) <= maxBytes) return content;
  const envelope = {
    truncated: true,
    message: 'Incomplete tool result: context limit exceeded. Preview only; do not advance pagination from this preview. Request a smaller result if needed.',
    preview: '',
  };
  let remaining = maxBytes - utf8Length(JSON.stringify(envelope));
  if (remaining < 0) {
    const marker = '[truncated]';
    return maxBytes >= marker.length ? marker : maxBytes >= 3 ? '…' : '.'.repeat(Math.floor(maxBytes));
  }
  for (const character of content) {
    const cost = utf8Length(JSON.stringify(character).slice(1, -1));
    if (cost > remaining) break;
    remaining -= cost;
    envelope.preview += character;
  }
  return JSON.stringify(envelope);
};
