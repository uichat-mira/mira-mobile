import type { ChatMessage, Session } from '../types';
import { miraHostClient } from '../api/miraHostClient';
import {
  assertDesktopConnectionActive,
  requestDesktopConnection,
} from '../connectivity/desktopConnectionAuthority';
import type { ChatAttachment } from '../chat/chatAttachment';
import type { ConversationRuntime, RuntimeEvent } from './conversationRuntime';

export class RemoteHostRuntime implements ConversationRuntime {
  readonly kind = 'remote-host' as const;
  readonly supportsAgent = false;

  listSessions(): Promise<Session[]> {
    requestDesktopConnection('direct');
    return miraHostClient.listSessions();
  }

  async deleteSession(sessionId: string): Promise<void> {
    assertDesktopConnectionActive('direct');
    return miraHostClient.deleteSession(sessionId);
  }

  getMessages(sessionId: string): Promise<ChatMessage[]> {
    requestDesktopConnection('direct');
    return miraHostClient.getMessages(sessionId);
  }

  async sendMessage(
    sessionId: string,
    input: string,
    options?: { messageId?: string; attachments?: readonly ChatAttachment[] },
  ): Promise<AsyncIterable<RuntimeEvent>> {
    assertDesktopConnectionActive('direct');
    // Remote V1 has no attachment upload route. Images travel inline as data
    // URLs, which the Host chat schema accepts; text files have no Host-side
    // representation here, so the caller must not send them to this runtime.
    const imageParts = (options?.attachments ?? [])
      .filter(
        (attachment): attachment is ChatAttachment & { dataUrl: string } =>
          attachment.kind === 'image' && typeof attachment.dataUrl === 'string',
      )
      .map(attachment => ({
        image: attachment.dataUrl,
        filename: attachment.name,
        mediaType: attachment.mimeType,
      }));
    const stream = await miraHostClient.sendMessage(
      sessionId,
      input,
      options?.messageId,
      imageParts,
    );
    return (async function* () {
      for await (const delta of stream) yield { type: 'text-delta' as const, delta };
      yield { type: 'finish' as const, reason: 'stop' };
    })();
  }

  cancelActiveRun(): void {
    miraHostClient.cancelCurrentSend();
  }
}
