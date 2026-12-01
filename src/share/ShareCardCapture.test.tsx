import React from 'react';
import { Image, PixelRatio, Platform } from 'react-native';
import type { ReactTestRenderer } from 'react-test-renderer';
import renderer, { act } from 'react-test-renderer';
import { SHARE_CARD_CAPTURE_MAX_HEIGHT } from './shareCardLayout';
import type { ShareCardModel, ShareCardPage } from './shareCardModel';
import { requestShareCardCapture, ShareCardCaptureRoot } from './ShareCardCapture';
import { captureRef } from './viewShotAdapter';

jest.mock('../chat/AssistantMarkdown', () => {
  const mockReact = require('react');
  return {
    AssistantMarkdown: (props: { content: string; variant: string }) =>
      mockReact.createElement('AssistantMarkdown', props),
  };
});

jest.mock('./viewShotAdapter', () => ({
  captureRef: jest.fn(),
}));

const mockCaptureRef = captureRef as jest.MockedFunction<typeof captureRef>;

const page: ShareCardPage = {
  part: 1,
  pageCount: 1,
  messages: [
    {
      id: 'm-1',
      role: 'user',
      content: '你好',
      continuedFromPrevious: false,
      continuesNext: false,
    },
  ],
};

const model: ShareCardModel = {
  title: '测试对话',
  date: '2026.09.15',
  messages: page.messages,
  totalCount: 1,
  pages: [page],
};

const fireReadySignals = (tree: ReactTestRenderer, height = 1200) => {
  tree.root.findByProps({ testID: 'share-card-capture-target' }).props.onLayout({
    nativeEvent: { layout: { x: 0, y: 0, width: 540, height } },
  });
  const logos = tree.root.findAllByType(Image);
  expect(logos).toHaveLength(2);
  logos.forEach((logo) => logo.props.onLoad());
};

const captureError = (capture: Promise<string>): Promise<Error> =>
  capture.then(
    () => Promise.reject(new Error('Expected capture to reject')),
    (error: unknown) =>
      error instanceof Error ? error : new Error(String(error)),
  );

describe('ShareCardCaptureRoot', () => {
  let tree: ReactTestRenderer | null = null;

  const mountRoot = () => {
    act(() => {
      tree = renderer.create(<ShareCardCaptureRoot />);
    });
  };

  afterEach(() => {
    if (tree) {
      act(() => tree?.unmount());
      tree = null;
    }
    jest.useRealTimers();
    jest.clearAllMocks();
  });

  it('rejects when the capture root is absent', async () => {
    await expect(requestShareCardCapture(model, page)).rejects.toThrow('not mounted');
  });

  it('rejects a concurrent request while one capture is active', async () => {
    mountRoot();

    let first!: Promise<string>;
    act(() => {
      first = requestShareCardCapture(model, page);
    });

    await expect(requestShareCardCapture(model, page)).rejects.toThrow(
      'already in progress',
    );

    const firstError = captureError(first);
    act(() => {
      tree?.unmount();
      tree = null;
    });
    expect((await firstError).message).toContain('unmounted');
  });

  it('times out cleanly and accepts a later request', async () => {
    jest.useFakeTimers();
    mountRoot();

    let first!: Promise<string>;
    act(() => {
      first = requestShareCardCapture(model, page, { timeoutMs: 50 });
    });
    const firstError = captureError(first);
    act(() => jest.advanceTimersByTime(50));
    expect((await firstError).message).toContain('timed out');

    let second!: Promise<string>;
    act(() => {
      second = requestShareCardCapture(model, page, { timeoutMs: 50 });
    });
    const secondError = captureError(second);
    act(() => jest.advanceTimersByTime(50));
    expect((await secondError).message).toContain('timed out');
  });

  it('waits for layout and both raster assets before capturing a fixed-size PNG', async () => {
    mockCaptureRef.mockResolvedValueOnce('file:///tmp/mira-share-card.png');
    mountRoot();

    let capture!: Promise<string>;
    act(() => {
      capture = requestShareCardCapture(model, page);
    });

    const logos = tree?.root.findAllByType(Image) ?? [];
    expect(logos).toHaveLength(2);
    act(() => {
      tree?.root.findByProps({ testID: 'share-card-capture-target' }).props.onLayout({
        nativeEvent: { layout: { x: 0, y: 0, width: 540, height: 1200 } },
      });
      logos[0]?.props.onLoad();
    });
    expect(mockCaptureRef).not.toHaveBeenCalled();

    await act(async () => {
      logos[1]?.props.onLoad();
      await expect(capture).resolves.toBe('file:///tmp/mira-share-card.png');
    });

    expect(mockCaptureRef).toHaveBeenCalledTimes(1);
    const captureOptions = mockCaptureRef.mock.calls[0]?.[1];
    expect(captureOptions).toMatchObject({
      format: 'png',
      result: 'tmpfile',
      fileName: 'mira-share-card-1-of-1',
    });
    expect(captureOptions?.width).toBeCloseTo(
      Platform.OS === 'ios' ? 1080 / PixelRatio.get() : 1080,
    );
    expect(captureOptions?.height).toBeCloseTo(
      Platform.OS === 'ios' ? 2400 / PixelRatio.get() : 2400,
    );
  });

  it('rejects a page that unexpectedly exceeds the safe capture height', async () => {
    mountRoot();

    let capture!: Promise<string>;
    act(() => {
      capture = requestShareCardCapture(model, page);
    });
    const failure = captureError(capture);

    await act(async () => {
      if (!tree) throw new Error('capture root missing');
      fireReadySignals(tree, SHARE_CARD_CAPTURE_MAX_HEIGHT + 1);
    });
    await expect(failure).resolves.toMatchObject({
      message: expect.stringContaining('safe capture height'),
    });
    expect(mockCaptureRef).not.toHaveBeenCalled();
  });

  it('recovers the queue after native capture failure', async () => {
    mockCaptureRef
      .mockRejectedValueOnce(new Error('native capture failed'))
      .mockResolvedValueOnce('file:///tmp/recovered.png');
    mountRoot();

    let first!: Promise<string>;
    act(() => {
      first = requestShareCardCapture(model, page);
    });
    await act(async () => {
      if (!tree) throw new Error('capture root missing');
      fireReadySignals(tree);
      await expect(first).rejects.toThrow('native capture failed');
    });

    let second!: Promise<string>;
    act(() => {
      second = requestShareCardCapture(model, page);
    });
    await act(async () => {
      if (!tree) throw new Error('capture root missing');
      fireReadySignals(tree);
      await expect(second).resolves.toBe('file:///tmp/recovered.png');
    });

    expect(mockCaptureRef).toHaveBeenCalledTimes(2);
  });

  it('does not let a stale root cleanup reject work owned by a newer root', async () => {
    mockCaptureRef.mockResolvedValueOnce('file:///tmp/new-root.png');

    let staleRoot!: ReactTestRenderer;
    let currentRoot!: ReactTestRenderer;
    act(() => {
      staleRoot = renderer.create(<ShareCardCaptureRoot />);
      currentRoot = renderer.create(<ShareCardCaptureRoot />);
    });

    let capture!: Promise<string>;
    act(() => {
      capture = requestShareCardCapture(model, page);
    });

    act(() => staleRoot.unmount());

    await act(async () => {
      fireReadySignals(currentRoot);
      await expect(capture).resolves.toBe('file:///tmp/new-root.png');
    });

    act(() => currentRoot.unmount());
  });

  it('falls back to an older live root after the newest root unmounts', async () => {
    mockCaptureRef.mockResolvedValueOnce('file:///tmp/older-root.png');

    let olderRoot!: ReactTestRenderer;
    let newerRoot!: ReactTestRenderer;
    act(() => {
      olderRoot = renderer.create(<ShareCardCaptureRoot />);
      newerRoot = renderer.create(<ShareCardCaptureRoot />);
    });

    act(() => newerRoot.unmount());

    let capture!: Promise<string>;
    act(() => {
      capture = requestShareCardCapture(model, page);
    });

    await act(async () => {
      fireReadySignals(olderRoot);
      await expect(capture).resolves.toBe('file:///tmp/older-root.png');
    });

    act(() => olderRoot.unmount());
  });
});
