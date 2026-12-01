import type { ChatMessage, Session } from '../types';
import { miraHostClient } from '../api/miraHostClient';
import { assertDesktopConnectionActive, requestDesktopConnection } from '../connectivity/desktopConnectionAuthority';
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
    options?: { messageId?: string },
  ): Promise<AsyncIterable<RuntimeEvent>> {
    assertDesktopConnectionActive('direct');
    const stream = await miraHostClient.sendMessage(sessionId, input, options?.messageId);
    return (async function* () {
      for await (const delta of stream) yield { type: 'text-delta' as const, delta };
      yield { type: 'finish' as const, reason: 'stop' };
    })();
  }

  cancelActiveRun(): void {
    miraHostClient.cancelCurrentSend();
  }
}
