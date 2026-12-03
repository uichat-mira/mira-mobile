// 会话图片 / 文件在本机的真实缓存占用。
//
// 会话里看过的图片与附件不由 App 主动落盘：图片交给平台图片栈下载并缓存，
// 文本附件只在查看时临时读取（composer 选中的附件在内存里，发完即释放）。
// 因此可统计、可清理的只有平台缓存这一层：
// - Android：Fresco 的图片磁盘缓存（RN 的 <Image> 默认走 Fresco）；
// - iOS：NSURLCache 的磁盘网络缓存（RCTImageLoader 经默认 URLSession 读写响应）。
// 原生模块缺失时必须明确不可用，不能把「读不到」当成 0 字节假装成功。

import { NativeModules, Platform } from 'react-native';

export interface ConversationMediaCacheUsage {
  /** 图片缓存字节数。 */
  imageBytes: number;
  /** 网络响应缓存字节数。 */
  networkBytes: number;
  /** 合计字节数由 JS 统一计算，不信任原生返回的合计值。 */
  totalBytes: number;
}

export interface ConversationMediaCacheRuntime {
  isAvailable(): boolean;
  readUsage(): Promise<ConversationMediaCacheUsage>;
  clear(): Promise<void>;
}

interface NativeMediaCacheModule {
  getUsage(): Promise<unknown>;
  clear(): Promise<void>;
}

const MODULE_NAME = 'MiraMediaCache';

const getNativeModule = (): NativeMediaCacheModule | null => {
  const module = NativeModules[MODULE_NAME] as NativeMediaCacheModule | undefined;
  if (
    !module ||
    typeof module.getUsage !== 'function' ||
    typeof module.clear !== 'function'
  ) {
    return null;
  }
  return module;
};

const toByteCount = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  return Math.floor(value);
};

/** 原生返回值必须校验：缺失、负数与非数字一律按 0，脏数据不得进入统计。 */
export const normalizeMediaCacheUsage = (
  raw: unknown,
): ConversationMediaCacheUsage => {
  const record =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const imageBytes = toByteCount(record.imageBytes);
  const networkBytes = toByteCount(record.networkBytes);
  return { imageBytes, networkBytes, totalBytes: imageBytes + networkBytes };
};

export class NativeConversationMediaCache implements ConversationMediaCacheRuntime {
  constructor(
    private readonly resolveModule: () => NativeMediaCacheModule | null = getNativeModule,
  ) {}

  isAvailable() {
    return this.resolveModule() !== null;
  }

  async readUsage(): Promise<ConversationMediaCacheUsage> {
    const module = this.resolveModule();
    if (!module) {
      throw new Error('Conversation media cache is not installed in this build');
    }
    return normalizeMediaCacheUsage(await module.getUsage());
  }

  async clear(): Promise<void> {
    const module = this.resolveModule();
    if (!module) {
      throw new Error('Conversation media cache is not installed in this build');
    }
    await module.clear();
  }
}

export const conversationMediaCache = new NativeConversationMediaCache();

/**
 * 两个平台的缓存层不同，说明文案必须跟随平台，
 * 否则会把「系统网络缓存」误描述成「App 自己的图片目录」。
 */
export const describeConversationMediaCache = (
  platform: string = Platform.OS,
): string =>
  platform === 'ios'
    ? '会话中看过的图片与附件进入系统网络缓存；清理后再次查看会重新从 Mira Host 读取'
    : '会话中看过的图片进入图片磁盘缓存；文件只在查看时临时读取，不长期落盘';
