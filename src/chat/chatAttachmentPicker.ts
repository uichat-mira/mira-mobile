import {
  errorCodes,
  isErrorWithCode,
  pick,
} from '@react-native-documents/picker';
import { launchCamera, launchImageLibrary, type Asset } from 'react-native-image-picker';
import ReactNativeBlobUtil from 'react-native-blob-util';
import { NativeModules, Platform } from 'react-native';
import {
  check,
  PERMISSIONS,
  request,
  RESULTS,
  type Permission,
  type PermissionStatus,
} from 'react-native-permissions';
import {
  MAX_FILE_TEXT_BYTES,
  MAX_IMAGE_BYTES,
  createAttachmentId,
  isSupportedImageMimeType,
  isSupportedTextFile,
  type ChatAttachment,
} from './chatAttachment';

// Device capability boundary for composer attachments.
//
// This adapter owns platform pickers, permission prompts and file reading. It
// returns plain in-memory attachments so no runtime or UI layer depends on a
// specific native picker library.

export class AttachmentSelectionError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'cancelled'
      | 'denied'
      | 'unsupported'
      | 'read-failed'
      | 'too-large',
  ) {
    super(message);
    this.name = 'AttachmentSelectionError';
  }
}

const cameraPermission: Permission =
  Platform.OS === 'ios' ? PERMISSIONS.IOS.CAMERA : PERMISSIONS.ANDROID.CAMERA;

const ensureCameraPermission = async (): Promise<void> => {
  let next: PermissionStatus;
  try {
    const current = await check(cameraPermission);
    next =
      current === RESULTS.DENIED ? await request(cameraPermission) : current;
  } catch {
    throw new AttachmentSelectionError(
      '无法检查相机权限，请稍后重试',
      'read-failed',
    );
  }

  if (next === RESULTS.GRANTED || next === RESULTS.LIMITED) return;
  if (next === RESULTS.BLOCKED) {
    throw new AttachmentSelectionError(
      '相机权限已被关闭，请在系统设置中允许 Mira 使用相机',
      'denied',
    );
  }
  if (next === RESULTS.UNAVAILABLE) {
    throw new AttachmentSelectionError('当前设备无法使用相机', 'unsupported');
  }
  throw new AttachmentSelectionError('需要相机权限才能拍照', 'denied');
};

// The system picker needs a concrete list of text-like UTTypes/MIME types; the
// library's predefined `types` map has no markdown/code entries, so declare the
// same set the runtime accepts.
const IOS_TEXT_DOCUMENT_TYPES = [
  'text/plain',
  'application/json',
  'text/csv',
  'text/comma-separated-values',
  'text/html',
  'text/markdown',
  'public.plain-text',
  'public.json',
  'public.comma-separated-values-text',
  'public.html',
];

// DocumentsUI hides entries whose provider MIME type it cannot match, and code
// files frequently report application/octet-stream. Android therefore opens the
// full document tree and text-likeness is decided by `isSupportedTextFile`.
const ANDROID_TEXT_DOCUMENT_TYPES = ['*/*'];

interface NativePickedImage {
  uri: string;
  fileName?: string | null;
  mimeType?: string | null;
  size?: number | null;
}

interface NativeImagePickerModule {
  pickImage(options: {
    maxDimension: number;
    quality: number;
  }): Promise<NativePickedImage>;
}

// Read lazily so a host without the native module degrades with a clear error
// instead of failing while this module is being imported.
const getNativeImagePicker = (): NativeImagePickerModule | undefined =>
  NativeModules.MiraImagePicker as NativeImagePickerModule | undefined;

const extensionOf = (name: string): string => {
  const index = name.lastIndexOf('.');
  return index >= 0 ? name.slice(index + 1).toLowerCase() : '';
};

const guessImageMimeType = (asset: Asset): string => {
  if (asset.type && isSupportedImageMimeType(asset.type)) return asset.type;
  switch (extensionOf(asset.fileName ?? '')) {
    case 'png':
      return 'image/png';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    default:
      return 'image/jpeg';
  }
};

const stripFileScheme = (uri: string): string => uri.replace(/^file:\/\//, '');

const readFileAsBase64 = (uri: string): Promise<string> =>
  ReactNativeBlobUtil.fs.readFile(stripFileScheme(uri), 'base64');

const buildImageAttachment = (
  name: string,
  mimeType: string,
  size: number,
  base64: string,
): ChatAttachment => ({
  id: createAttachmentId(),
  kind: 'image',
  name,
  mimeType,
  size,
  dataUrl: `data:${mimeType};base64,${base64}`,
});

const imageFromAsset = async (asset: Asset): Promise<ChatAttachment> => {
  if (typeof asset.fileSize === 'number' && asset.fileSize > MAX_IMAGE_BYTES) {
    throw new AttachmentSelectionError(
      '图片超过 8 MB，请选择更小的图片',
      'too-large',
    );
  }
  const mimeType = guessImageMimeType(asset);
  if (!isSupportedImageMimeType(mimeType)) {
    throw new AttachmentSelectionError('不支持这张图片的格式', 'unsupported');
  }
  // `includeBase64` returns base64 without a data prefix, so build the data URL
  // here rather than re-reading the picked file.
  const base64 =
    asset.base64 ??
    (asset.uri ? await readFileAsBase64(asset.uri) : null);
  if (!base64) {
    throw new AttachmentSelectionError('无法读取这张图片', 'read-failed');
  }
  return buildImageAttachment(
    asset.fileName ?? `image-${Date.now()}.jpg`,
    mimeType,
    asset.fileSize ?? Math.ceil((base64.length * 3) / 4),
    base64,
  );
};

const isImagePickerCancellation = (result: {
  didCancel?: boolean;
}): boolean => result.didCancel === true;

/**
 * Android opens the vendor gallery through `ACTION_PICK`.
 *
 * `launchImageLibrary` maps to AndroidX `PickVisualMedia`. Devices without an
 * in-OS photo picker have to download the Google Play services photopicker
 * module first, which cannot complete where Google services are unavailable.
 * `ACTION_PICK` is served by the installed gallery app and works offline.
 */
const pickImageFromAndroidGallery = async (): Promise<ChatAttachment> => {
  const imagePicker = getNativeImagePicker();
  if (!imagePicker) {
    throw new AttachmentSelectionError(
      '当前版本缺少相册选择组件，请更新应用',
      'unsupported',
    );
  }
  let picked: NativePickedImage;
  try {
    picked = await imagePicker.pickImage({
      maxDimension: 2048,
      quality: 85,
    });
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    if (code === 'E_CANCELLED') {
      throw new AttachmentSelectionError('已取消', 'cancelled');
    }
    if (code === 'E_UNAVAILABLE') {
      throw new AttachmentSelectionError('无法打开相册', 'read-failed');
    }
    // Native decode failures are reported in English for the log, but the
    // composer must show something the user can act on.
    throw new AttachmentSelectionError(
      '无法读取这张图片，请换一张或改为截图后重试',
      'read-failed',
    );
  }
  const mimeType = picked.mimeType ?? 'image/jpeg';
  if (!isSupportedImageMimeType(mimeType)) {
    throw new AttachmentSelectionError('不支持这张图片的格式', 'unsupported');
  }
  if (typeof picked.size === 'number' && picked.size > MAX_IMAGE_BYTES) {
    throw new AttachmentSelectionError(
      '图片超过 8 MB，请选择更小的图片',
      'too-large',
    );
  }
  const base64 = await readFileAsBase64(picked.uri);
  if (!base64) {
    throw new AttachmentSelectionError('无法读取这张图片', 'read-failed');
  }
  return buildImageAttachment(
    picked.fileName ?? `image-${Date.now()}.jpg`,
    mimeType,
    picked.size ?? Math.ceil((base64.length * 3) / 4),
    base64,
  );
};

/** Opens the photo library and returns one image attachment. */
export const pickImageAttachment = async (): Promise<ChatAttachment> => {
  if (Platform.OS === 'android') {
    return pickImageFromAndroidGallery();
  }
  const result = await launchImageLibrary({
    mediaType: 'photo',
    selectionLimit: 1,
    includeBase64: true,
    maxWidth: 2048,
    maxHeight: 2048,
    quality: 0.8,
  });
  if (isImagePickerCancellation(result)) {
    throw new AttachmentSelectionError('已取消', 'cancelled');
  }
  if (result.errorCode === 'permission') {
    throw new AttachmentSelectionError('需要相册访问权限才能选择图片', 'denied');
  }
  if (result.errorCode) {
    throw new AttachmentSelectionError(
      result.errorMessage ?? '无法打开相册',
      'read-failed',
    );
  }
  const asset = result.assets?.[0];
  if (!asset) {
    throw new AttachmentSelectionError('没有选择图片', 'cancelled');
  }
  return imageFromAsset(asset);
};

/** Captures one photo with the device camera. */
export const captureImageAttachment = async (): Promise<ChatAttachment> => {
  await ensureCameraPermission();
  const result = await launchCamera({
    mediaType: 'photo',
    includeBase64: true,
    maxWidth: 2048,
    maxHeight: 2048,
    quality: 0.8,
    saveToPhotos: false,
  });
  if (isImagePickerCancellation(result)) {
    throw new AttachmentSelectionError('已取消', 'cancelled');
  }
  if (result.errorCode === 'permission') {
    throw new AttachmentSelectionError('需要相机权限才能拍照', 'denied');
  }
  if (result.errorCode) {
    throw new AttachmentSelectionError(
      result.errorMessage ?? '无法打开相机',
      'read-failed',
    );
  }
  const asset = result.assets?.[0];
  if (!asset) {
    throw new AttachmentSelectionError('没有拍摄照片', 'cancelled');
  }
  return imageFromAsset(asset);
};

/** Opens the document picker and reads one text-like file into memory. */
export const pickFileAttachment = async (): Promise<ChatAttachment> => {
  let picked: { uri: string; name: string | null; type: string | null; size?: number | null };
  try {
    const [file] =
      Platform.OS === 'android'
        ? // `import` maps to ACTION_GET_CONTENT and writes every MIME type into
          // the Intent `type` as a `a|b|c` string. Android requires a single
          // MIME there, so DocumentsUI ended up with no selectable entries.
          // `open` maps to ACTION_OPEN_DOCUMENT, which filters correctly.
          await pick({
            mode: 'open',
            type: ANDROID_TEXT_DOCUMENT_TYPES,
            allowMultiSelection: false,
          })
        : await pick({
            type: IOS_TEXT_DOCUMENT_TYPES,
            allowMultiSelection: false,
          });
    if (!file) {
      throw new AttachmentSelectionError('已取消', 'cancelled');
    }
    picked = file;
  } catch (error) {
    if (error instanceof AttachmentSelectionError) throw error;
    if (isErrorWithCode(error) && error.code === errorCodes.OPERATION_CANCELED) {
      throw new AttachmentSelectionError('已取消', 'cancelled');
    }
    throw new AttachmentSelectionError('无法打开文件选择器', 'read-failed');
  }

  const name = picked.name ?? 'attachment.txt';
  const mimeType = picked.type ?? 'text/plain';
  if (!isSupportedTextFile(mimeType, name)) {
    throw new AttachmentSelectionError(
      '仅支持文本类文件（代码、Markdown、CSV、JSON 等）',
      'unsupported',
    );
  }
  if (typeof picked.size === 'number' && picked.size > MAX_FILE_TEXT_BYTES) {
    throw new AttachmentSelectionError(
      '文本文件超过 1 MB，请选择更小的文件',
      'too-large',
    );
  }
  const text = await ReactNativeBlobUtil.fs.readFile(
    stripFileScheme(picked.uri),
    'utf8',
  );
  if (typeof text !== 'string' || text.length === 0) {
    throw new AttachmentSelectionError(
      '这个文件没有可读取的文本内容',
      'unsupported',
    );
  }
  return {
    id: createAttachmentId(),
    kind: 'file',
    name,
    mimeType,
    size: picked.size ?? text.length,
    text,
  };
};
