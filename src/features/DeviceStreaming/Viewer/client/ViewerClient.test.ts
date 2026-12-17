import { STREAM_VIEWER_PORT_CHANNEL } from '@lobechat/electron-client-ipc/streaming';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ViewerClient } from './ViewerClient';
import { DISPLAY_SOURCE } from './viewerState';

const SIM = { kind: 'simulator', udid: 'A' } as const;

describe('ViewerClient source selection', () => {
  let host: MessagePort;
  let sent: Array<{ source?: unknown; type: string }>;
  let client: ViewerClient;

  beforeEach(async () => {
    vi.stubGlobal('VideoDecoder', { isConfigSupported: async () => ({ supported: false }) });
    const channel = new MessageChannel();
    host = channel.port1;
    sent = [];
    host.onmessage = ({ data }) => sent.push(data);
    client = new ViewerClient({ onClipboardNotice: () => {}, probe: false, viewerName: 'laptop' });
    client.connect();
    window.dispatchEvent(
      new MessageEvent('message', { data: STREAM_VIEWER_PORT_CHANNEL, ports: [channel.port2] }),
    );
    await vi.waitFor(() => expect(sent.some((message) => message.type === 'hello')).toBe(true));
  });

  afterEach(() => {
    host.close();
    vi.unstubAllGlobals();
  });

  const fromHost = async (message: unknown) => {
    host.postMessage({ message, type: 'control' });
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const selects = () => sent.filter((message) => message.type === 'select');

  it('lets a source that failed to open be chosen again', async () => {
    await fromHost({ codec: 'hevc', height: 2622, source: SIM, type: 'selected', width: 1206 });
    client.selectSource(DISPLAY_SOURCE);
    await fromHost({ code: 'screen_recording_denied', message: 'denied', type: 'error' });

    // The picker shows what is still streaming, so picking the desktop again is a new choice.
    expect(client.getSnapshot().selected).toBe('A');
    expect(client.getSnapshot().error?.code).toBe('screen_recording_denied');
    client.selectSource(DISPLAY_SOURCE);
    await vi.waitFor(() => expect(selects()).toHaveLength(2));
    expect(selects()[1].source).toEqual({ kind: 'display' });
  });

  it('keeps a source that opened view-only selected', async () => {
    client.selectSource(DISPLAY_SOURCE);
    await fromHost({ code: 'input_unavailable', message: 'view only', type: 'error' });
    expect(client.getSnapshot().selected).toBe(DISPLAY_SOURCE);
  });
});
