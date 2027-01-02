import { STREAM_VIEWER_PORT_CHANNEL } from '@lobechat/electron-client-ipc/streaming';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ViewerClient } from './ViewerClient';
import { DISPLAY_SOURCE, streamWindowTitle } from './viewerState';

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

  it('shows what it waits for while the PC asks, until the connection is up', async () => {
    host.postMessage({ reason: 'remote_control_asking', type: 'waiting' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.getSnapshot().waiting).toBe('remote_control_asking');
    host.postMessage({ state: 'connected', type: 'connection' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.getSnapshot().waiting).toBeUndefined();
  });

  it('knows what the publisher identity showed, and shows the digits while the Mac compares them', async () => {
    host.postMessage({ identity: { pairingCode: '503091', status: 'verified' }, type: 'identity' });
    await fromHost({ state: 'pending', type: 'consent' });
    expect(client.getSnapshot()).toMatchObject({
      comparingCode: false,
      consentPending: true,
      identity: { pairingCode: '503091', status: 'verified' },
    });
    await fromHost({ state: 'confirm-code', type: 'consent' });
    expect(client.getSnapshot()).toMatchObject({ comparingCode: true, consentPending: true });
    await fromHost({ state: 'granted', type: 'consent' });
    expect(client.getSnapshot()).toMatchObject({ comparingCode: false, consentPending: false });
  });

  it('keeps which Simulator a device body belongs to', async () => {
    const body = {
      buttons: [],
      height: 910,
      model: 'iPhone 17 Pro',
      radius: 80,
      screen: { height: 874, radius: 62, width: 402, x: 18, y: 18 },
      width: 438,
    };
    await fromHost({ body, type: 'device-body', udid: 'A' });
    expect(client.getSnapshot().body).toEqual({ body, udid: 'A' });
  });

  it('sends how far to open a foldable', async () => {
    client.hinge.set(120);
    await vi.waitFor(() => expect(sent).toContainEqual({ angle: 120, type: 'hinge' }));
  });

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

  it('asks for the desktop as soon as the Mac lists its sources', async () => {
    await fromHost({ display: { available: true }, simulators: [], type: 'sources' });
    await vi.waitFor(() => expect(selects()).toHaveLength(1));
    expect(selects()[0].source).toEqual({ kind: 'display' });
  });

  it('asks for the desktop again after it was refused or a permission was missing', async () => {
    client.selectSource(DISPLAY_SOURCE);
    await fromHost({ code: 'consent_denied', message: 'refused', type: 'error' });
    client.reopenSource(DISPLAY_SOURCE);
    expect(client.getSnapshot()).toMatchObject({ error: undefined, selected: DISPLAY_SOURCE });

    // View only: the desktop streams and is still chosen, so picking it again would do nothing.
    await fromHost({ code: 'input_unavailable', message: 'no accessibility', type: 'error' });
    client.reopenSource(DISPLAY_SOURCE);
    await vi.waitFor(() => expect(selects()).toHaveLength(3));
    expect(client.getSnapshot().error).toBeUndefined();
  });

  it('goes back to the source still streaming when viewing the desktop is refused', async () => {
    await fromHost({ codec: 'hevc', height: 2622, source: SIM, type: 'selected', width: 1206 });
    client.selectSource(DISPLAY_SOURCE);
    await fromHost({ code: 'consent_denied', message: 'refused', type: 'error' });
    expect(client.getSnapshot()).toMatchObject({ selected: 'A', streaming: 'A' });
    client.selectSource(DISPLAY_SOURCE);
    await vi.waitFor(() => expect(selects()).toHaveLength(2));
  });

  it('keeps the warning that controls are off once the first frame of that source arrives', async () => {
    client.selectSource(DISPLAY_SOURCE);
    await fromHost({ code: 'input_unavailable', message: 'no accessibility', type: 'error' });
    await fromHost({
      codec: 'hevc',
      height: 2160,
      source: { kind: 'display' },
      type: 'selected',
      width: 3840,
    });
    expect(client.getSnapshot()).toMatchObject({
      error: { code: 'input_unavailable' },
      streaming: DISPLAY_SOURCE,
    });
  });

  it('lets a source the Mac stopped be chosen again', async () => {
    client.selectSource(DISPLAY_SOURCE);
    await fromHost({
      codec: 'hevc',
      height: 2160,
      source: { kind: 'display' },
      type: 'selected',
      width: 3840,
    });
    await fromHost({ code: 'source_stopped', message: 'capture stopped', type: 'error' });
    expect(client.getSnapshot()).toMatchObject({ selected: undefined, streaming: undefined });
    client.selectSource(DISPLAY_SOURCE);
    await vi.waitFor(() => expect(selects()).toHaveLength(2));
  });

  it('says the viewer could not start when its stream host dies before connecting', async () => {
    host.close();
    await vi.waitFor(() =>
      expect(client.getSnapshot()).toMatchObject({
        connection: 'ended',
        endReason: 'host_start_failed',
      }),
    );
  });

  it('ends the session when the stream host goes away without saying so', async () => {
    await fromHost({ display: { available: false }, simulators: [], type: 'sources' });
    host.close();
    await vi.waitFor(() =>
      expect(client.getSnapshot()).toMatchObject({ connection: 'ended', endReason: 'host_exited' }),
    );
  });

  it('keeps the reason the host gave when its port closes afterwards', async () => {
    host.postMessage({ reason: 'peer_closed', type: 'ended' });
    await vi.waitFor(() => expect(client.getSnapshot().connection).toBe('ended'));
    host.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(client.getSnapshot().endReason).toBe('peer_closed');
  });

  it('asks for a fresh keyframe when a new source starts, in case its first frame came first', async () => {
    const keyframes = () => sent.filter((message) => message.type === 'keyframe').length;
    const before = keyframes();
    await fromHost({
      codec: 'hevc',
      height: 2160,
      source: { kind: 'display' },
      type: 'selected',
      width: 3840,
    });
    await vi.waitFor(() => expect(keyframes()).toBe(before + 1));
    await fromHost({
      codec: 'hevc',
      height: 1080,
      source: { kind: 'display' },
      type: 'selected',
      width: 1920,
    });
    await vi.waitFor(() => expect(sourceSizes).toHaveLength(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(keyframes()).toBe(before + 1);
  });

  it('refits the last confirmed picture on demand without selecting the source again', async () => {
    await fromHost({ codec: 'hevc', height: 2622, source: SIM, type: 'selected', width: 1206 });
    await fromHost({
      codec: 'hevc',
      height: 800,
      source: { kind: 'display' },
      type: 'selected',
      width: 1200,
    });
    sourceSizes.length = 0;
    const before = selects().length;
    client.fitWindow?.();
    expect(sourceSizes).toEqual([{ height: 800, width: 1200 }]);
    expect(selects()).toHaveLength(before);
    client.dispose();
    client.fitWindow?.();
    expect(sourceSizes).toHaveLength(1);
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

  it('follows the confirmed window title through renames and desktop fallback', async () => {
    const title = () => streamWindowTitle(client.getSnapshot());
    const selected = { codec: 'hevc', height: 600, type: 'selected', width: 800 };
    const window = { app: 'Safari', id: 7, title: 'Docs' };
    await fromHost({ type: 'windows', windows: [window] });
    client.selectSource('window:7');
    expect(title()).toBeUndefined();
    await fromHost({ ...selected, source: { kind: 'window', windowId: 7 } });
    expect(title()).toBe('Docs — Safari');
    await fromHost({ type: 'window-title', window: { ...window, title: 'Inbox' } });
    expect(title()).toBe('Inbox — Safari');
    await fromHost({ type: 'window-title', window: { ...window, title: '' } });
    expect(title()).toBe('Safari');
    await fromHost({ ...selected, source: { kind: 'display' } });
    await fromHost({ type: 'window-title', window });
    expect(title()).toBeUndefined();

    await fromHost({ type: 'windows', windows: [{ ...window, title: 'Calendar' }] });
    await fromHost({ ...selected, source: { kind: 'window', windowId: 7 } });
    expect(title()).toBe('Calendar — Safari');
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

describe('ViewerClient lock screen, cursor and files', () => {
  let host: MessagePort;
  let sent: Array<{ id?: number; password?: string; path?: string; type: string }>;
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
  const unlocks = () => sent.filter((message) => message.type === 'unlock');

  it('follows each dropped file until it is saved, and cancels one that is removed', async () => {
    const files = () => client.getSnapshot().files;
    client.sendFiles([
      { name: 'a.txt', path: '/a.txt' },
      { name: 'web.png', path: null },
      { name: 'b.txt', path: '/b.txt' },
    ]);
    expect(files().map(({ state }) => state)).toEqual(['queued', 'failed', 'queued']);
    const [a, web, b] = files();
    await vi.waitFor(() =>
      expect(sent.filter(({ type }) => type === 'file-send')).toEqual([
        { id: a.id, path: '/a.txt', type: 'file-send' },
        { id: b.id, path: '/b.txt', type: 'file-send' },
      ]),
    );

    host.postMessage({ type: 'file', update: { id: a.id, savedAs: 'a 2.txt', state: 'done' } });
    await vi.waitFor(() =>
      expect(files()[0]).toEqual({ id: a.id, name: 'a.txt', savedAs: 'a 2.txt', state: 'done' }),
    );
    client.removeFile(web.id);
    client.removeFile(b.id);
    await vi.waitFor(() => expect(sent.at(-1)).toEqual({ id: b.id, type: 'file-cancel' }));
    expect(sent.filter(({ type }) => type === 'file-cancel')).toHaveLength(1);
    expect(files().map(({ id }) => id)).toEqual([a.id]);
  });

  it('drops the files of one drop together where they were let go on the picture', async () => {
    const files = () => client.getSnapshot().files;
    client.sendFiles(
      [
        { name: 'a.txt', path: '/a.txt' },
        { name: 'web.png', path: null },
        { name: 'b.txt', path: '/b.txt' },
      ],
      { x: 0.25, y: 0.75 },
    );
    const [a, , b] = files();
    await vi.waitFor(() =>
      expect(sent.filter(({ type }) => type.startsWith('file-'))).toEqual([
        { batch: 1, id: a.id, path: '/a.txt', type: 'file-send' },
        { batch: 1, id: b.id, path: '/b.txt', type: 'file-send' },
        { batch: 1, type: 'file-place', x: 0.25, y: 0.75 },
      ]),
    );
    host.postMessage({
      type: 'file',
      update: { id: a.id, placedIn: 'Telegram', savedAs: 'a.txt', state: 'done' },
    });
    await vi.waitFor(() =>
      expect(files()[0]).toEqual({
        id: a.id,
        name: 'a.txt',
        placedIn: 'Telegram',
        savedAs: 'a.txt',
        state: 'done',
      }),
    );
  });

  it('asks the Mac what is under files dragged over the picture, at most every 100 ms', async () => {
    vi.useFakeTimers();
    try {
      const hovers = () => sent.filter(({ type }) => type === 'drop-hover');
      client.hoverDrop({ x: 0.1, y: 0.1 });
      client.hoverDrop({ x: 0.2, y: 0.2 });
      client.hoverDrop({ x: 0.3, y: 0.3 });
      await vi.advanceTimersByTimeAsync(0);
      expect(hovers()).toEqual([{ type: 'drop-hover', x: 0.1, y: 0.1 }]);
      await vi.advanceTimersByTimeAsync(100);
      expect(hovers()).toEqual([
        { type: 'drop-hover', x: 0.1, y: 0.1 },
        { type: 'drop-hover', x: 0.3, y: 0.3 },
      ]);
      const target = {
        app: 'Telegram',
        droppable: true,
        rect: { height: 0.5, width: 0.5, x: 0, y: 0 },
        type: 'drop-target',
      };
      host.postMessage({ message: target, type: 'control' });
      await vi.waitFor(() =>
        expect(client.getSnapshot().dropTarget).toEqual({
          app: 'Telegram',
          droppable: true,
          rect: { height: 0.5, width: 0.5, x: 0, y: 0 },
        }),
      );
      client.hoverDrop(undefined);
      expect(client.getSnapshot().dropTarget).toBeUndefined();
      // An answer still on its way after the files left the picture is not shown.
      host.postMessage({ message: target, type: 'control' });
      await vi.advanceTimersByTimeAsync(10);
      expect(client.getSnapshot().dropTarget).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('asks for no drop when none of the dropped things is a file here', async () => {
    client.sendFiles([{ name: 'web.png', path: null }], { x: 0.5, y: 0.5 });
    client.sendFiles([{ name: 'c.txt', path: '/c.txt' }]);
    await vi.waitFor(() => expect(sent.some(({ type }) => type === 'file-send')).toBe(true));
    expect(sent.filter(({ type }) => type === 'file-place')).toEqual([]);
  });

  it('fails files still on their way when the view ends, and keeps the saved ones', async () => {
    client.sendFiles([
      { name: 'a.txt', path: '/a.txt' },
      { name: 'b.txt', path: '/b.txt' },
    ]);
    const [a] = client.getSnapshot().files;
    host.postMessage({ type: 'file', update: { id: a.id, savedAs: 'a.txt', state: 'done' } });
    host.postMessage({ reason: 'peer_closed', type: 'ended' });
    await vi.waitFor(() =>
      expect(client.getSnapshot().files).toMatchObject([
        { state: 'done' },
        { reason: 'ended', state: 'failed' },
      ]),
    );
  });

  it('follows the lock screen of the streamed Mac', async () => {
    expect(client.getSnapshot().screenLocked).toBe(false);
    await fromHost({ locked: true, type: 'screen-lock' });
    expect(client.getSnapshot().screenLocked).toBe(true);
    await fromHost({ locked: false, type: 'screen-lock' });
    expect(client.getSnapshot().screenLocked).toBe(false);
  });

  it('sends the password once and resolves with what the Mac answered', async () => {
    await fromHost({ locked: true, type: 'screen-lock' });
    const outcome = client.unlock('secret');
    const again = client.unlock('secret');
    expect(client.getSnapshot().unlocking).toBe(true);
    await vi.waitFor(() => expect(unlocks()).toEqual([{ password: 'secret', type: 'unlock' }]));

    await fromHost({ outcome: 'still_locked', type: 'unlock-result' });
    await expect(outcome).resolves.toBe('still_locked');
    await expect(again).resolves.toBe('still_locked');
    expect(client.getSnapshot().unlocking).toBe(false);
  });

  it("keeps each cursor image it was sent and shows the streamed Mac's current one", async () => {
    const arrow = { height: 22, hotX: 12, hotY: 11, sourceWidth: 1512, width: 23 };
    await fromHost({ ...arrow, id: 'arrow', png: 'QVJST1c=', type: 'cursor' });
    await fromHost({
      height: 32,
      hotX: 12,
      hotY: 8,
      id: 'hand',
      png: 'SEFORA==',
      sourceWidth: 1512,
      type: 'cursor',
      width: 32,
    });
    await fromHost({ ...arrow, id: 'arrow', sourceWidth: 800, type: 'cursor' });
    expect(client.getSnapshot().cursor).toEqual({
      ...arrow,
      sourceWidth: 800,
      url: 'data:image/png;base64,QVJST1c=',
    });

    await fromHost({ ...arrow, id: 'never-sent', type: 'cursor' });
    expect(client.getSnapshot().cursor?.url).toBe('data:image/png;base64,QVJST1c=');
  });

  it('settles a pending unlock when the session ends', async () => {
    const outcome = client.unlock('secret');
    host.postMessage({ reason: 'peer_closed', type: 'ended' });
    await expect(outcome).resolves.toBe('ended');
  });
});

describe('ViewerClient clipboard sync', () => {
  const DESKTOP = {
    codec: 'hevc',
    height: 2160,
    source: { kind: 'display' },
    type: 'selected',
    width: 3840,
  };
  let host: MessagePort;
  let client: ViewerClient;
  let notices: Array<[notice: string, detail?: string]>;
  let switches: boolean[];
  let sent: Array<{ active?: boolean; type: string }>;

  const setup = async (enabled: boolean) => {
    vi.stubGlobal('VideoDecoder', { isConfigSupported: async () => ({ supported: false }) });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const channel = new MessageChannel();
    host = channel.port1;
    sent = [];
    notices = [];
    switches = [];
    host.onmessage = ({ data }) => sent.push(data);
    client = new ViewerClient({
      clipboardSync: { read: () => enabled, write: (value) => switches.push(value) },
      onClipboardNotice: (...notice) => notices.push(notice),
      probe: false,
      viewerName: 'laptop',
    });
    client.connect();
    window.dispatchEvent(
      new MessageEvent('message', { data: STREAM_VIEWER_PORT_CHANNEL, ports: [channel.port2] }),
    );
    await vi.waitFor(() => expect(sent.some((message) => message.type === 'hello')).toBe(true));
  };
  const post = async (message: unknown) => {
    host.postMessage(message);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const show = (message: unknown) => post({ message, type: 'control' });
  const showDesktop = async () => {
    await show({ display: { available: true }, simulators: [], type: 'sources' });
    await show(DESKTOP);
  };
  const told = async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    return sent.filter((message) => message.type === 'clipboard-sync').map(({ active }) => active);
  };

  afterEach(() => {
    client.dispose();
    host.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('syncs while the window showing the desktop has focus', async () => {
    await setup(true);
    expect(await told()).toEqual([]);
    await showDesktop();
    expect(await told()).toEqual([true]);
    window.dispatchEvent(new FocusEvent('blur'));
    expect(await told()).toEqual([true, false]);
    window.dispatchEvent(new FocusEvent('focus'));
    expect(await told()).toEqual([true, false, true]);
    await show({ ...DESKTOP, source: SIM });
    expect(await told()).toEqual([true, false, true, false]);
  });

  it('stays off until switched on, and keeps the choice', async () => {
    await setup(false);
    await showDesktop();
    expect(await told()).toEqual([]);
    client.setClipboardSync(true);
    expect(await told()).toEqual([true]);
    client.setClipboardSync(false);
    expect(await told()).toEqual([true, false]);
    expect(switches).toEqual([true, false]);
  });

  it('says what could not be synced without ending a transfer the user asked for', async () => {
    await setup(true);
    await showDesktop();
    client.fetchClipboard();
    await post({ action: 'sync-failed', reason: 'too-large', type: 'clipboard' });
    expect(notices).toEqual([['syncTooLarge', undefined]]);
    expect(client.getSnapshot().clipboardBusy).toBe('fetch');
  });
});
