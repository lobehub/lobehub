import { STREAM_VIEWER_PORT_CHANNEL } from '@lobechat/electron-client-ipc/streaming';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ViewerClient } from './ViewerClient';
import { DISPLAY_SOURCE } from './viewerState';

const SIM = { kind: 'simulator', udid: 'A' } as const;

describe('ViewerClient source selection', () => {
  let host: MessagePort;
  let sent: Array<{ input?: unknown; source?: unknown; type: string }>;
  let client: ViewerClient;
  let sourceSizes: Array<{ height: number; width: number }>;

  beforeEach(async () => {
    vi.stubGlobal('VideoDecoder', { isConfigSupported: async () => ({ supported: false }) });
    const channel = new MessageChannel();
    host = channel.port1;
    sent = [];
    host.onmessage = ({ data }) => sent.push(data);
    sourceSizes = [];
    client = new ViewerClient({
      onClipboardNotice: () => {},
      onSourceSize: (size) => sourceSizes.push(size),
      probe: false,
      viewerName: 'laptop',
    });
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

  it('lets any source be chosen after one failed to open in place of the previous', async () => {
    await fromHost({ codec: 'hevc', height: 2622, source: SIM, type: 'selected', width: 1206 });
    client.selectSource(DISPLAY_SOURCE);
    await fromHost({ code: 'screen_recording_denied', message: 'denied', type: 'error' });

    // The Mac closed the Simulator before the desktop failed: nothing streams, nothing is chosen.
    expect(client.getSnapshot()).toMatchObject({
      error: { code: 'screen_recording_denied' },
      selected: undefined,
      streaming: undefined,
    });
    client.selectSource(DISPLAY_SOURCE);
    client.selectSource('A');
    await vi.waitFor(() => expect(selects()).toHaveLength(3));
    expect(
      selects()
        .slice(1)
        .map((message) => message.source),
    ).toEqual([{ kind: 'display' }, SIM]);
  });

  it('goes back to the source still streaming when viewing the desktop is refused', async () => {
    await fromHost({ codec: 'hevc', height: 2622, source: SIM, type: 'selected', width: 1206 });
    client.selectSource(DISPLAY_SOURCE);
    await fromHost({ code: 'consent_denied', message: 'refused', type: 'error' });
    expect(client.getSnapshot()).toMatchObject({ selected: 'A', streaming: 'A' });
    client.selectSource(DISPLAY_SOURCE);
    await vi.waitFor(() => expect(selects()).toHaveLength(2));
  });

  it('reports the size of each source the publisher starts streaming', async () => {
    await fromHost({ codec: 'hevc', height: 2622, source: SIM, type: 'selected', width: 1206 });
    client.selectSource(DISPLAY_SOURCE);
    await fromHost({
      codec: 'hevc',
      height: 2160,
      source: { kind: 'display' },
      type: 'selected',
      width: 3840,
    });
    expect(sourceSizes).toEqual([
      { height: 2622, width: 1206 },
      { height: 2160, width: 3840 },
    ]);
  });

  it('presses ⌘ again once the Mac falls back to the desktop, whose input starts with nothing held', async () => {
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    const detach = client.attachCanvas(canvas);
    const keys = () => sent.filter((message) => message.type === 'input').map(({ input }) => input);
    const press = (code: string) =>
      canvas.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, code, metaKey: true }));

    await fromHost({
      codec: 'hevc',
      height: 900,
      source: { kind: 'window', windowId: 7 },
      type: 'selected',
      width: 1440,
    });
    press('KeyW');
    await fromHost({
      codec: 'hevc',
      height: 2160,
      source: { kind: 'display' },
      type: 'selected',
      width: 3840,
    });
    press('KeyQ');
    await vi.waitFor(() =>
      expect(keys().at(-1)).toEqual({ code: 'KeyQ', phase: 'down', t: 'key' }),
    );
    expect(keys().at(-2)).toEqual({ code: 'MetaLeft', phase: 'down', t: 'key' });
    detach();
    canvas.remove();
  });

  it('asks for the desktop windows and keeps the answer, streaming a picked one', async () => {
    client.listWindows();
    await vi.waitFor(() => expect(sent.at(-1)).toEqual({ type: 'list-windows' }));
    const windows = [{ app: 'Safari', id: 7, title: 'Docs' }];
    await fromHost({ type: 'windows', windows });
    expect(client.getSnapshot().windows).toEqual(windows);

    client.selectSource('window:7');
    await vi.waitFor(() =>
      expect(selects().at(-1)).toEqual({ source: { kind: 'window', windowId: 7 }, type: 'select' }),
    );
  });

  it('stops talking to the host once disposed', async () => {
    client.dispose();
    const before = sent.length;
    client.selectSource(DISPLAY_SOURCE);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent).toHaveLength(before);
    expect(client.getSnapshot().connection).toBe('ended');
  });

  it('keeps a source that opened view-only selected', async () => {
    client.selectSource(DISPLAY_SOURCE);
    await fromHost({ code: 'input_unavailable', message: 'view only', type: 'error' });
    expect(client.getSnapshot().selected).toBe(DISPLAY_SOURCE);
  });
});
