/**
 * Transitional trusted policy for the existing Who-You service instance.
 *
 * This module owns no MCP execution, no parameter defaults and no result
 * shaping. The MCP service remains authoritative for tool schemas, arguments,
 * limits, pagination, coverage and failures. The two declarations below are the
 * remaining safe client boundary while the service has no standard metadata
 * for private results or a scope-filtered `tools/list`:
 *
 * - `sensitiveResult` classification keeps the existing per-call disclosure of
 *   mail results to the model.
 * - the known-tool set lets the registry apply the pre-existing read-only
 *   admission scope without matching unrelated services by name prefix.
 *
 * Both are transitional. MOB-109 records the server metadata prerequisite; no
 * new service should need an entry here.
 */
const READ_SEARCH = 'whoyou_mail_search';
const READ_MESSAGE = 'whoyou_mail_message_get';

export const whoYouSensitiveDataKind = (toolName: string): string | null =>
  toolName === READ_SEARCH ? 'mailbox-search'
    : toolName === READ_MESSAGE ? 'mailbox-message' : null;

const WHO_YOU_TOOL_NAMES = new Set([
  READ_SEARCH,
  READ_MESSAGE,
  'whoyou_whoami',
  'whoyou_mailbox_list',
  'whoyou_mail_send',
  'whoyou_mailbox_delete',
]);

export const isWhoYouServiceTool = (toolName: string): boolean =>
  WHO_YOU_TOOL_NAMES.has(toolName);
