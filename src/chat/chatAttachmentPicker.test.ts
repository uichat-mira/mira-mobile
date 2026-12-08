import { launchCamera, launchImageLibrary } from 'react-native-image-picker';
import { pick } from '@react-native-documents/picker';
import ReactNativeBlobUtil from 'react-native-blob-util';
import { check, request, RESULTS } from 'react-native-permissions';
import { NativeModules, Platform } from 'react-native';
import {
  AttachmentSelectionError,
  captureImageAttachment,
  pickFileAttachment,
  pickImageAttachment,
} from './chatAttachmentPicker';

jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(),
  launchCamera: jest.fn(),
}));
jest.mock('@react-native-documents/picker', () => ({
  pick: jest.fn(),
  errorCodes: { OPERATION_CANCELED: 'OPERATION_CANCELED' },
  isErrorWithCode: (error: unknown) =>
    Boolean(error && typeof error === 'object' && 'code' in error),
}));
jest.mock('react-native-blob-util', () => ({
  __esModule: true,
  default: { fs: { readFile: jest.fn() } },
}));
jest.mock('react-native-permissions', () => ({
  check: jest.fn(),
  request: jest.fn(),
  RESULTS: {
    UNAVAILABLE: 'unavailable',
    DENIED: 'denied',
    BLOCKED: 'blocked',
    GRANTED: 'granted',
    LIMITED: 'limited',
  },
  PERMISSIONS: {
    IOS: { CAMERA: 'ios.permission.CAMERA' },
    ANDROID: { CAMERA: 'android.permission.CAMERA' },
  },
}));
// The module under test only needs Platform and NativeModules from React Native;
// pulling in the real package would require the native DevMenu turbo module.
jest.mock('react-native', () => ({
  Platform: { OS: 'android', select: (options: any) => options.android },
  NativeModules: { MiraImagePicker: { pickImage: jest.fn() } },
}));

const mockedLibrary = launchImageLibrary as jest.MockedFunction<
  typeof launchImageLibrary
>;
const mockedCamera = launchCamera as jest.MockedFunction<typeof launchCamera>;
const mockedPick = pick as jest.MockedFunction<typeof pick>;
const readFile = ReactNativeBlobUtil.fs.readFile as jest.MockedFunction<
  typeof ReactNativeBlobUtil.fs.readFile
>;
const mockedCheck = check as jest.MockedFunction<typeof check>;
const mockedRequest = request as jest.MockedFunction<typeof request>;
const nativePicker = NativeModules.MiraImagePicker as {
  pickImage: jest.Mock;
};

const setPlatform = (os: 'android' | 'ios') => {
  Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
};

const expectCode = async (
  promise: Promise<unknown>,
  code: AttachmentSelectionError['code'],
) => {
  await expect(promise).rejects.toMatchObject({ code });
};

describe('chat attachment picker', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    nativePicker.pickImage.mockReset();
    setPlatform('android');
    mockedCheck.mockResolvedValue(RESULTS.GRANTED);
  });

  test('opens the Android gallery through the native module, not the Play services picker', async () => {
    nativePicker.pickImage.mockResolvedValueOnce({
      uri: 'file:///cache/mira-picked-images/picked-1.jpg',
      fileName: 'pic.jpg',
      mimeType: 'image/jpeg',
      size: 4,
    });
    readFile.mockResolvedValueOnce('AAAA' as never);

    await expect(pickImageAttachment()).resolves.toMatchObject({
      kind: 'image',
      name: 'pic.jpg',
      mimeType: 'image/jpeg',
      dataUrl: 'data:image/jpeg;base64,AAAA',
    });

    expect(nativePicker.pickImage).toHaveBeenCalledWith({
      maxDimension: 2048,
      quality: 85,
    });
    expect(mockedLibrary).not.toHaveBeenCalled();
    expect(readFile).toHaveBeenCalledWith(
      '/cache/mira-picked-images/picked-1.jpg',
      'base64',
    );
  });

  test('maps native cancellation and missing gallery to typed errors', async () => {
    nativePicker.pickImage.mockRejectedValueOnce(
      Object.assign(new Error('cancelled'), { code: 'E_CANCELLED' }),
    );
    await expectCode(pickImageAttachment(), 'cancelled');

    nativePicker.pickImage.mockRejectedValueOnce(
      Object.assign(new Error('no gallery'), { code: 'E_UNAVAILABLE' }),
    );
    await expectCode(pickImageAttachment(), 'read-failed');
  });

  test('never surfaces the native decode wording to the composer', async () => {
    nativePicker.pickImage.mockRejectedValueOnce(
      Object.assign(new Error('Unable to open the picked image'), {
        code: 'E_FAILED',
      }),
    );

    await expect(pickImageAttachment()).rejects.toThrow(
      '无法读取这张图片，请换一张或改为截图后重试',
    );
  });

  test('rejects a gallery image above the size limit without reading it', async () => {
    nativePicker.pickImage.mockResolvedValueOnce({
      uri: 'file:///cache/mira-picked-images/picked-2.jpg',
      fileName: 'big.jpg',
      mimeType: 'image/jpeg',
      size: 9 * 1024 * 1024,
    });
    await expectCode(pickImageAttachment(), 'too-large');
    expect(readFile).not.toHaveBeenCalled();
  });

  test('keeps the iOS library picker unchanged', async () => {
    setPlatform('ios');
    mockedLibrary.mockResolvedValueOnce({
      assets: [
        {
          base64: 'AAAA',
          fileName: 'pic.png',
          type: 'image/png',
          fileSize: 4,
          uri: 'file:///tmp/pic.png',
        },
      ],
    });
    await expect(pickImageAttachment()).resolves.toMatchObject({
      kind: 'image',
      name: 'pic.png',
      mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AAAA',
    });
    expect(nativePicker.pickImage).not.toHaveBeenCalled();
  });

  test('reports camera permission denial before capture', async () => {
    mockedCheck.mockResolvedValueOnce(RESULTS.DENIED);
    mockedRequest.mockResolvedValueOnce(RESULTS.DENIED);

    await expectCode(captureImageAttachment(), 'denied');

    expect(mockedRequest).toHaveBeenCalledTimes(1);
    expect(mockedCamera).not.toHaveBeenCalled();
  });

  test('launches the camera after permission is granted', async () => {
    mockedCheck.mockResolvedValueOnce(RESULTS.DENIED);
    mockedRequest.mockResolvedValueOnce(RESULTS.GRANTED);
    mockedCamera.mockResolvedValueOnce({ didCancel: true });

    await expectCode(captureImageAttachment(), 'cancelled');

    expect(mockedRequest).toHaveBeenCalledTimes(1);
    expect(mockedCamera).toHaveBeenCalledTimes(1);
  });

  test('rejects camera images above the size limit before reading them', async () => {
    mockedCamera.mockResolvedValueOnce({
      assets: [
        {
          base64: 'AAAA',
          fileName: 'big.jpg',
          type: 'image/jpeg',
          fileSize: 9 * 1024 * 1024,
        },
      ],
    });
    await expectCode(captureImageAttachment(), 'too-large');
  });

  test('opens Android documents in open mode with a single wildcard type', async () => {
    mockedPick.mockResolvedValueOnce([
      {
        uri: 'content://docs/notes.md',
        name: 'notes.md',
        type: 'text/markdown',
        size: 7,
      },
    ] as never);
    readFile.mockResolvedValueOnce('# Notes' as never);

    await expect(pickFileAttachment()).resolves.toMatchObject({
      kind: 'file',
      name: 'notes.md',
      text: '# Notes',
    });

    expect(mockedPick).toHaveBeenCalledWith({
      mode: 'open',
      type: ['*/*'],
      allowMultiSelection: false,
    });
    expect(readFile).toHaveBeenCalledWith('content://docs/notes.md', 'utf8');
  });

  test('keeps the iOS document type list and import mode', async () => {
    setPlatform('ios');
    mockedPick.mockResolvedValueOnce([
      {
        uri: 'file:///tmp/notes.md',
        name: 'notes.md',
        type: 'text/markdown',
        size: 7,
      },
    ] as never);
    readFile.mockResolvedValueOnce('# Notes' as never);

    await pickFileAttachment();

    expect(mockedPick).toHaveBeenCalledWith({
      type: expect.arrayContaining(['public.plain-text', 'text/markdown']),
      allowMultiSelection: false,
    });
    expect(readFile).toHaveBeenCalledWith('/tmp/notes.md', 'utf8');
  });

  test('treats picker cancellation as a cancelled selection', async () => {
    mockedPick.mockRejectedValueOnce(
      Object.assign(new Error('cancel'), { code: 'OPERATION_CANCELED' }),
    );
    await expectCode(pickFileAttachment(), 'cancelled');
  });

  test('rejects unsupported binary files', async () => {
    mockedPick.mockResolvedValueOnce([
      {
        uri: 'content://docs/doc.pdf',
        name: 'doc.pdf',
        type: 'application/pdf',
        size: 10,
      },
    ] as never);
    await expectCode(pickFileAttachment(), 'unsupported');
  });
});
