import { Alert } from 'react-native';
import type { HoldDraftSelection } from './ChatComposer';
import { pickFileAttachment, pickImageAttachment } from './chatAttachmentPicker';
import type { LocalRetryInteraction } from '../runtime/localTurnRetry';

const ask = (title: string, message: string, action: string) => new Promise<boolean>(resolve => {
  Alert.alert(title, message, [
    { text: '取消', style: 'cancel', onPress: () => resolve(false) },
    { text: action, onPress: () => resolve(true) },
  ], { cancelable: true, onDismiss: () => resolve(false) });
});

export function localRetryInteraction(
  attemptId: string, holdSelection: HoldDraftSelection | null,
): LocalRetryInteraction {
  async function prompt<T>(show: () => Promise<T>): Promise<T> {
    const restore = holdSelection?.();
    try {
      return await show();
    } finally {
      restore?.();
    }
  }

  return {
    attemptId,
    chooseMissing: ref => prompt(async () => {
      const detail = ref.kind === 'image' ? '图片缺失或无法读取' : '文件正文未保存在历史中';
      if (!await ask('需要原附件', '「' + ref.name + '」' + detail + '。请补选原件，补齐后再确认发送。', '补选原件')) {
        return null;
      }
      try {
        return await (ref.kind === 'image' ? pickImageAttachment() : pickFileAttachment());
      } catch {
        return null;
      }
    }),
    confirm(recipient, count, checkEffects) {
      const items = count ? '和 ' + count + ' 个原附件' : '';
      const warning = checkEffects ? '\n上次操作可能已经生效。请核实结果，避免重复执行工具。' : '';
      return prompt(() => ask('确认重试原消息',
        '将使用当前配置的凭据，把原消息' + items + '发送至 ' + recipient +
        '。如已更换凭据，请确认接收账号。' + warning, '确认重试'));
    },
  };
}
