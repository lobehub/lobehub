import { STREAM_VIEWER_PORT_CHANNEL } from '@lobechat/electron-client-ipc/streaming';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ViewerClient } from './ViewerClient';

const HEVC = 'hvc1.1.6.H156.B0';

/** WebCodecs is missing in jsdom: a decoder whose backlog the test sets. */
class FakeDecoder {
  static backlog = 0;
  static isConfigSupported = async () => ({ supported: true });
  state = 'unconfigured';
  get decodeQueueSize() {
    return FakeDecoder.backlog;
  }
  configure() {
    this.state = 'configured';
  }
  decode() {}
  close() {
    this.state = 'closed';
  }
}

class FakeChunk {
  constructor(readonly init: { type: 'delta' | 'key' }) {}
}

describe('ViewerClient keyframe recovery', () => {
  let host: MessagePort;
  let viewer: MessagePort;
  let sent: Array<{ type: string }>;
  let now: number;

  beforeEach(() => {
    vi.stubGlobal('VideoDecoder', FakeDecoder);
    vi.stubGlobal('EncodedVideoChunk', FakeChunk);
    FakeDecoder.backlog = 0;
    now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    sent = [];
  });

  afterEach(() => {
    host.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const open = async () => {
    const channel = new MessageChannel();
    host = channel.port1;
    viewer = channel.port2;
    // Recorded as they are sent: the trip to the host's end takes as long as the event loop is busy.
    vi.spyOn(viewer, 'postMessage').mockImplementation((message) => sent.push(message));
    const client = new ViewerClient({
      onClipboardNotice: () => {},
      probe: false,
      viewerName: 'laptop',
    });
    client.connect();
    window.dispatchEvent(
      new MessageEvent('message', { data: STREAM_VIEWER_PORT_CHANNEL, ports: [viewer] }),
    );
    await vi.waitFor(() => expect(sent.some(({ type }) => type === 'hello')).toBe(true));
    return client;
  };

  /** Resolves once the client has handled the unit: its own listener was added first. */
  const unit = async (key: boolean) => {
    const handled = new Promise((resolve) =>
      viewer.addEventListener('message', resolve, { once: true }),
    );
    host.postMessage({
      codec: 'h265',
      codecString: key ? HEVC : undefined,
      data: new ArrayBuffer(8),
      key,
      paramSetsChanged: false,
      receivedWallMs: Date.now(),
      type: 'access-unit',
    });
    await handled;
  };
  const keyframeRequests = () => sent.filter(({ type }) => type === 'keyframe').length;

  it('asks again while deltas keep arriving and the requested keyframe never comes', async () => {
    await open();
    await unit(true);
    // The decoder falls behind: the delta is dropped and a keyframe requested.
    FakeDecoder.backlog = 3;
    await unit(false);
    expect(keyframeRequests()).toBe(1);

    // That request was lost on the way. Deltas keep coming; none can be decoded.
    FakeDecoder.backlog = 0;
    now += 100;
    await unit(false);
    expect(keyframeRequests()).toBe(1);
    now += 500;
    await unit(false);
    expect(keyframeRequests()).toBe(2);
  });

  it('stops asking once a keyframe arrives', async () => {
    await open();
    await unit(true);
    FakeDecoder.backlog = 3;
    await unit(false);
    FakeDecoder.backlog = 0;
    await unit(true);
    now += 2000;
    await unit(false);
    expect(keyframeRequests()).toBe(1);
  });
});
