import { launchCamera, launchImageLibrary } from 'react-native-image-picker';
import { pick } from '@react-native-documents/picker';
import ReactNativeBlobUtil from 'react-native-blob-util';
import { check, request, RESULTS } from 'react-native-permissions';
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

const expectCode = async (
  promise: Promise<unknown>,
  code: AttachmentSelectionError['code'],
) => {
  await expect(promise).rejects.toMatchObject({ code });
};

describe('chat attachment picker', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockedCheck.mockResolvedValue(RESULTS.GRANTED);
  });

  test('builds an inline data URL from a library image', async () => {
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
  });

  test('reports a cancelled library selection and permission denial', async () => {
    mockedLibrary.mockResolvedValueOnce({ didCancel: true });
    await expectCode(pickImageAttachment(), 'cancelled');
    mockedLibrary.mockResolvedValueOnce({ errorCode: 'permission' });
    await expectCode(pickImageAttachment(), 'denied');
  });

  test('requests camera permission before capture and fails closed when denied', async () => {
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

  test('rejects images above the size limit before reading them', async () => {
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

  test('reads a text file into memory', async () => {
    mockedPick.mockResolvedValueOnce([
      {
        uri: 'file:///tmp/notes.md',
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
        uri: 'file:///tmp/doc.pdf',
        name: 'doc.pdf',
        type: 'application/pdf',
        size: 10,
      },
    ] as never);
    await expectCode(pickFileAttachment(), 'unsupported');
  });
});
