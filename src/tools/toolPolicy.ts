export const DEFAULT_MAX_TOOL_RESULT_BYTES = 32_000;

export const limitToolResult = (
  content: string,
  maxBytes = DEFAULT_MAX_TOOL_RESULT_BYTES,
): string => {
  if (maxBytes <= 0) return '';
  let bytes = 0;
  let result = '';
  for (const character of content) {
    const encodedLength = encodeURIComponent(character).replace(/%[0-9A-F]{2}/gu, 'x').length;
    if (bytes + encodedLength > maxBytes) break;
    bytes += encodedLength;
    result += character;
  }
  return result;
};
