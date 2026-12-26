import type { ChatMessage } from '../types';
import type { ChatAttachment } from '../chat/chatAttachment';
import { LocalRetryError, restoreLocalAttachments } from '../local/localAttachmentStore';
import { matchesTarget, type LocalAttachmentRef } from '../local/localRequestOrigin';
import type { LocalSessionRepository } from '../local/localSessionRepository';
import type { LocalProviderConfig } from '../provider/providerConfigStore';

export interface LocalRetryInteraction {
  attemptId: string;
  chooseMissing(ref: LocalAttachmentRef): Promise<ChatAttachment | null>;
  confirm(recipient: string, attachmentCount: number, checkEffects: boolean): Promise<boolean>;
}

/** Reconstruct only the original user input. Reusing a message ID can never
 * turn today's composer contents into a retry of a different attachment. */
export async function prepareLocalRetry(
  sessionId: string, user: ChatMessage, config: LocalProviderConfig,
  repository: LocalSessionRepository, interaction?: LocalRetryInteraction, signal?: AbortSignal,
): Promise<ChatAttachment[]> {
  const origin = user.localRequest;
  const turn = user.localTurn;
  if (user.role !== 'user' || !turn || !origin) {
    throw new LocalRetryError('原消息的服务或附件信息不完整，请核对后重新选择附件并新建消息。');
  }
  if (turn.outcome === 'completed' || (interaction && interaction.attemptId !== turn.attemptId)) {
    throw new LocalRetryError('这条消息已有更新，请查看最新结果。');
  }
  if (turn.outcome === 'tool-uncertain') {
    throw new LocalRetryError('工具执行结果无法确认，请先核对实际结果。');
  }
  if (!matchesTarget(origin, config)) {
    throw new LocalRetryError('原服务或模型已变化，请先切回 ' +
      new URL(origin.endpoint).host + ' 的 ' + origin.model + ' 并核对协议。');
  }
  const checkEffects = Boolean(turn.toolActivity || turn.outcome === 'unknown');
  if (!interaction && (origin.attachments.length || checkEffects)) {
    throw new LocalRetryError('请先在原消息确认重试目标和附件。');
  }
  const attachments = await restoreLocalAttachments(
    sessionId, user.id, origin.attachments, repository.getRetryFiles(sessionId, user.id),
    async ref => {
      if (!interaction || signal?.aborted) return null;
      const replacement = await interaction.chooseMissing(ref);
      return signal?.aborted ? null : replacement;
    },
  );
  // The transcript contains neither a credential nor a derivative of one.
  // Ask about the current credential on every attachment retry, even when
  // provider ID, endpoint, protocol and model are all unchanged.
  if (interaction && (attachments.length || checkEffects)) {
    const recipient = config.name + ' (' + new URL(origin.endpoint).host + ') · ' + origin.model;
    if (signal?.aborted || !await interaction.confirm(recipient, attachments.length, checkEffects)) {
      throw new LocalRetryError('已取消重试，原消息未重新发送。');
    }
  }
  return attachments;
}
