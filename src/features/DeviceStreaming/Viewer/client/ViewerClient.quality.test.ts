import {
  STREAM_VIEWER_PORT_CHANNEL,
  type StreamQuality,
} from '@lobechat/electron-client-ipc/streaming';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ViewerClient } from './ViewerClient';

describe('ViewerClient quality', () => {
  let host: MessagePort;
  let sent: Array<{ type: string }>;
  let stored: StreamQuality;

  beforeEach(() => {
    vi.stubGlobal('VideoDecoder', { isConfigSupported: async () => ({ supported: false }) });
    sent = [];
    stored = {};
  });

  afterEach(() => {
    host.close();
    vi.unstubAllGlobals();
  });

  const open = async (offered = true) => {
    const channel = new MessageChannel();
    host = channel.port1;
    host.onmessage = ({ data }) => sent.push(data);
    const client = new ViewerClient({
      onClipboardNotice: () => {},
      probe: false,
      quality: offered
        ? {
            read: () => stored,
            write: (quality) => {
              stored = quality;
            },
          }
        : undefined,
      viewerName: 'laptop',
    });
    client.connect();
    window.dispatchEvent(
      new MessageEvent('message', { data: STREAM_VIEWER_PORT_CHANNEL, ports: [channel.port2] }),
    );
    await vi.waitFor(() => expect(sent.some(({ type }) => type === 'hello')).toBe(true));
    return client;
  };

  it('sends the remembered limits before it chooses a source, so the first picture has them', async () => {
    stored = { maxBitrate: 5_000_000, maxShortSide: 1080 };
    await open();
    host.postMessage({
      message: { display: { available: true }, quality: true, simulators: [], type: 'sources' },
      type: 'control',
    });
    await vi.waitFor(() =>
      expect(sent.map(({ type }) => type)).toEqual(['hello', 'quality', 'select']),
    );
    expect(sent[1]).toEqual({ maxBitrate: 5_000_000, maxShortSide: 1080, type: 'quality' });
  });

  it('changes one limit, keeps the other, and remembers both', async () => {
    stored = { maxShortSide: 1080 };
    const client = await open();
    client.setQuality({ maxBitrate: 2_000_000 });
    const both = { maxBitrate: 2_000_000, maxShortSide: 1080 };
    expect(client.getSnapshot().quality).toEqual(both);
    expect(stored).toEqual(both);
    await vi.waitFor(() => expect(sent.at(-1)).toEqual({ ...both, type: 'quality' }));

    client.setQuality({ maxShortSide: undefined });
    expect(client.getSnapshot().quality).toEqual({ maxBitrate: 2_000_000 });
    await vi.waitFor(() => expect(sent.at(-1)).toEqual({ maxBitrate: 2_000_000, type: 'quality' }));
  });

  it('says nothing about quality when it is automatic or not offered', async () => {
    const client = await open(false);
    expect(client.getSnapshot().quality).toBeUndefined();
    expect(sent.map(({ type }) => type)).toEqual(['hello']);
  });
});
