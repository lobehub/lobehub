import { STREAM_VIEWER_PORT_CHANNEL } from '@lobechat/electron-client-ipc/streaming';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ViewerClient } from './ViewerClient';

describe('ViewerClient keys for a Windows publisher', () => {
  let host: MessagePort;
  let detach: (() => void) | undefined;

  afterEach(() => {
    detach?.();
    host.close();
    vi.unstubAllGlobals();
  });

  /** A viewer attached to a canvas, with the publisher's `sources` already received. */
  const open = async (macKeyboard: boolean, platform?: string) => {
    vi.stubGlobal('VideoDecoder', { isConfigSupported: async () => ({ supported: false }) });
    const channel = new MessageChannel();
    host = channel.port1;
    const keys: string[] = [];
    host.onmessage = ({ data }) => {
      if (data.type === 'input' && data.input.t === 'key')
        keys.push(`${data.input.code}:${data.input.phase}`);
    };
    const client = new ViewerClient({
      macKeyboard,
      onClipboardNotice: () => {},
      probe: false,
      simulatorsOnly: true,
      viewerName: 'laptop',
    });
    client.connect();
    window.dispatchEvent(
      new MessageEvent('message', { data: STREAM_VIEWER_PORT_CHANNEL, ports: [channel.port2] }),
    );
    detach = client.attachCanvas(document.createElement('canvas'));
    host.postMessage({
      message: { display: { available: true }, platform, simulators: [], type: 'sources' },
      type: 'control',
    });
    await vi.waitFor(() => expect(client.getSnapshot().sources).toBeDefined());
    return keys;
  };

  /** Key events as a browser sends them: `metaKey` follows whether ⌘ is down after the event. */
  const type = (...events: Array<[type: 'keydown' | 'keyup', code: string]>) => {
    let metaKey = false;
    for (const [type, code] of events) {
      if (code.startsWith('Meta')) metaKey = type === 'keydown';
      document.body.dispatchEvent(new KeyboardEvent(type, { bubbles: true, code, metaKey }));
    }
  };

  it('sends ⌘C from a Mac as Ctrl+C to a Windows publisher', async () => {
    const keys = await open(true, 'win32');
    type(['keydown', 'MetaLeft'], ['keydown', 'KeyC'], ['keyup', 'KeyC'], ['keyup', 'MetaLeft']);
    await vi.waitFor(() => expect(keys).toHaveLength(4));
    expect(keys).toEqual(['ControlRight:down', 'KeyC:down', 'KeyC:up', 'ControlRight:up']);
  });

  it('sends ⌘ as it is to a Mac, including a publisher that predates the platform field', async () => {
    const keys = await open(true);
    type(['keydown', 'MetaLeft'], ['keyup', 'MetaLeft']);
    await vi.waitFor(() => expect(keys).toHaveLength(2));
    expect(keys).toEqual(['MetaLeft:down', 'MetaLeft:up']);
  });

  it('sends the Windows key as it is from a viewer that is not a Mac', async () => {
    const keys = await open(false, 'win32');
    type(['keydown', 'MetaLeft'], ['keyup', 'MetaLeft']);
    await vi.waitFor(() => expect(keys).toHaveLength(2));
    expect(keys).toEqual(['MetaLeft:down', 'MetaLeft:up']);
  });
});
