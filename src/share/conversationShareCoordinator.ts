import type { ChatMessage } from '../types';
import { requestShareCardCapture } from './ShareCardCapture';
import { SHARE_CARD_MAX_PAGES } from './shareCardLayout';
import { buildShareCardModel, type ShareCardModel, type ShareCardPage } from './shareCardModel';
import { sharePngFiles } from './systemShareAdapter';
import { releaseCapture } from './viewShotAdapter';

export interface ConversationShareDependencies {
  capture?: (model: ShareCardModel, page: ShareCardPage) => Promise<string>;
  sharePngs?: (uris: string[], title: string) => Promise<void>;
  release?: (uri: string) => void;
}

export type ConversationShareResult = 'shared' | 'busy' | 'empty';
export type ConversationShareInput = ShareCardModel | readonly ChatMessage[];

const isPreparedShareCardModel = (
  input: ConversationShareInput,
): input is ShareCardModel => !Array.isArray(input);

/**
 * Own the single-flight boundary between branded-card rasterization and the
 * native platform share sheet. It can prepare a model from a canonical message
 * snapshot, or accept the same prepared model used by the chat UI for immediate
 * empty-state feedback. Pages are captured one at a time so only one full-page
 * bitmap is alive at once; the platform receives every page in order.
 */
export class ConversationShareCoordinator {
  private active = false;
  private readonly capture: (model: ShareCardModel, page: ShareCardPage) => Promise<string>;
  private readonly sharePngs: (uris: string[], title: string) => Promise<void>;
  private readonly release: (uri: string) => void;

  constructor(dependencies: ConversationShareDependencies = {}) {
    this.capture = dependencies.capture ?? requestShareCardCapture;
    this.sharePngs = dependencies.sharePngs ?? sharePngFiles;
    this.release = dependencies.release ?? releaseCapture;
  }

  get isActive(): boolean {
    return this.active;
  }

  async share(
    input: ConversationShareInput,
    title?: string,
  ): Promise<ConversationShareResult> {
    if (this.active) return 'busy';

    const model = isPreparedShareCardModel(input)
      ? input
      : buildShareCardModel(input, title);
    if (!model || model.pages.length === 0) return 'empty';
    if (model.pages.length > SHARE_CARD_MAX_PAGES) {
      throw new Error(
        `Share image needs ${model.pages.length} pages, above the export limit of ${SHARE_CARD_MAX_PAGES}`,
      );
    }

    this.active = true;
    const uris: string[] = [];
    try {
      for (const page of model.pages) {
        uris.push(await this.capture(model, page));
      }
      await this.sharePngs(uris, model.title);
      return 'shared';
    } finally {
      // Captured tmp files are only staging for the share sheet; native share
      // copies or consumes them before settling.
      for (const uri of uris) {
        try {
          this.release(uri);
        } catch {
          // Releasing a stale tmp file must not turn a successful share into a
          // failure or hide the original capture/share error.
        }
      }
      this.active = false;
    }
  }
}
