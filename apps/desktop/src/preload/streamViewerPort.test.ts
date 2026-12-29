import {
  STREAM_VIEWER_PORT_CHANNEL,
  STREAM_VIEWER_PORT_REQUEST,
} from '@lobechat/electron-client-ipc/streaming';
import { describe, expect, it, vi } from 'vitest';

import { handOverStreamViewerPort } from './streamViewerPort';

const setUp = () => {
  let deliver: ((event: { ports: MessagePort[] }) => void) | undefined;
  let pageListener: ((event: MessageEvent) => void) | undefined;
  const page = {
    addEventListener: vi.fn((_type: 'message', listener: (event: MessageEvent) => void) => {
      pageListener = listener;
    }),
    postMessage: vi.fn(),
  };
  handOverStreamViewerPort(
    {
      on: (_channel, listener) => {
        deliver = listener;
      },
    },
    page,
  );
  const port = { name: 'port' } as unknown as MessagePort;
  return {
    deliverPort: () => deliver!({ ports: [port] }),
    page,
    port,
    request: (source: unknown = page) =>
      pageListener!({ data: STREAM_VIEWER_PORT_REQUEST, source } as unknown as MessageEvent),
  };
};

describe('handOverStreamViewerPort', () => {
  it('keeps a port that arrives before the page asks, and hands it over on the request', () => {
    const { deliverPort, page, port, request } = setUp();
    deliverPort();
    expect(page.postMessage).not.toHaveBeenCalled();
    request();
    expect(page.postMessage).toHaveBeenCalledWith(STREAM_VIEWER_PORT_CHANNEL, '*', [port]);
  });

  it('hands a port over as soon as it arrives when the page already asked', () => {
    const { deliverPort, page, port, request } = setUp();
    request();
    deliverPort();
    expect(page.postMessage).toHaveBeenCalledWith(STREAM_VIEWER_PORT_CHANNEL, '*', [port]);
  });

  it('hands a port over once, and ignores requests from other windows', () => {
    const { deliverPort, page, request } = setUp();
    request({});
    deliverPort();
    expect(page.postMessage).not.toHaveBeenCalled();
    request();
    request();
    expect(page.postMessage).toHaveBeenCalledTimes(1);
  });
});
