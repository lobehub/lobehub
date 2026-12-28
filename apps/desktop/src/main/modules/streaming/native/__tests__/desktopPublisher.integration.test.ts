import { execFileSync } from 'node:child_process';

import type { ControlMessage } from '@lobechat/electron-client-ipc/streaming';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { type ReceivedAccessUnit, ViewerSession } from '../../transport/viewerSession';
import { loopbackAvailable, startLoopback, takeCaptureLock, until } from './swiftLoopback';

// The Swift DesktopPublisher (apps/stream-mac) on this Mac's real screen, driven by the Electron
// viewer's transport as a viewer window would: hello, sources, select, consent, selected, frames,
// windows, input and quality. Input is recorded by the tool, never injected.

type Sent = ControlMessage;

let tool: ReturnType<typeof startLoopback> | undefined;
let viewer: ViewerSession | undefined;
afterEach(() => {
  viewer?.close();
  tool?.kill();
});

const connect = async (env: Record<string, string> = {}) => {
  tool = startLoopback(['--desktop'], env);
  const ready = await tool.waitFor('ready');
  const control: Sent[] = [];
  const units: ReceivedAccessUnit[] = [];
  const audio = { packets: 0 };
  let open = false;
  viewer = new ViewerSession({
    iceServers: [],
    onAccessUnit: (unit) => units.push(unit),
    onAudio: () => {
      audio.packets++;
    },
    onControl: (message) => control.push(message),
    onControlOpen: () => {
      open = true;
    },
    signaling: tool.signaling,
  });
  await until(() => open);
  viewer.sendControl({
    decoders: { h264: true, hevc: true },
    protocol: 1,
    type: 'hello',
    viewerName: 'Interop',
    viewport: { height: 800, width: 1280 },
  });
  const of = <T extends Sent['type']>(type: T) =>
    control.filter((message): message is Extract<Sent, { type: T }> => message.type === type);
  return { audio, control, of, screenRecording: ready.screenRecording === true, units, viewer };
};

const screenLocked = () =>
  /"CGSSessionScreenIsLocked"=Yes/.test(
    execFileSync('/usr/sbin/ioreg', ['-n', 'Root', '-d1'], { encoding: 'utf8' }),
  );

let releaseCapture: (() => void) | undefined;
beforeAll(async () => {
  releaseCapture = await takeCaptureLock();
}, 130_000);
afterAll(() => releaseCapture?.());

describe.skipIf(!loopbackAvailable)('Swift desktop publisher ↔ Electron viewer', () => {
  it('lists, asks, and streams the desktop and then one window, with input and quality', async (ctx) => {
    const { audio, of, screenRecording, units, viewer } = await connect();
    if (!screenRecording) ctx.skip(); // the terminal running the tests has no Screen Recording

    await until(() => of('sources').length > 0);
    expect(of('sources')[0]).toMatchObject({
      display: { available: true },
      quality: true,
      scale: true,
      // This Mac's own Simulators, whichever there are.
      simulators: expect.any(Array),
    });

    // Window titles are the desktop's content: none before the person at the Mac allowed it.
    viewer.sendControl({ type: 'list-windows' });
    await until(() => of('windows').length > 0);
    expect(of('windows')[0].windows).toEqual([]);

    viewer.sendControl({ source: { kind: 'display' }, type: 'select' });
    await until(() => of('consent').some((message) => message.state === 'granted'));
    expect(of('consent').map((message) => message.state)).toEqual(['pending', 'granted']);
    expect(of('unattended-credential')[0]?.credential).toBe('loopback-credential');
    await until(() => of('selected').length > 0);
    const selected = of('selected')[0];
    expect(selected).toMatchObject({ codec: 'hevc', source: { kind: 'display' } });
    // Fitted to the viewer's 1280×800 off the LAN (loopback counts as direct), even sides.
    expect(selected.width).toBeLessThanOrEqual(1280);
    expect(selected.height).toBeLessThanOrEqual(800);
    expect(selected.width % 2).toBe(0);
    await until(() => units.some((unit) => unit.codec === 'h265' && unit.key));

    // Sound, the lock screen and the cursor follow the source that opened.
    await until(() => of('audio').some((message) => message.enabled));
    await until(() => audio.packets > 5, 5000);
    await until(() => of('screen-lock').length > 0);
    // What this Mac's screen really is: an unattended run may find it locked.
    expect(of('screen-lock')[0].locked).toBe(screenLocked());
    await until(() => of('cursor').length > 0);
    const cursor = of('cursor')[0];
    expect(cursor.sourceWidth).toBeGreaterThan(0);
    expect(cursor.png).toEqual(expect.any(String));
    // The viewer's switch stops the sound at once.
    viewer.sendControl({ enabled: false, type: 'audio' });
    await until(() => of('audio').some((message) => !message.enabled));
    await new Promise((resolve) => setTimeout(resolve, 200));
    const silenced = audio.packets;
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(audio.packets).toBe(silenced);

    viewer.sendInput({ t: 'mouse-move', x: 0.25, y: 0.75 });
    await tool!.waitFor('pointer-applied');
    expect(tool!.events.find((event) => event.type === 'pointer-applied')).toMatchObject({
      global: false,
      kind: 'move',
      x: 0.25,
      y: 0.75,
    });
    viewer.sendInput({ code: 'KeyA', phase: 'down', t: 'key' });
    await tool!.waitFor('key-applied');
    expect(tool!.events.find((event) => event.type === 'key-applied')).toMatchObject({
      down: true,
      keyCode: 0,
    });

    // The viewer's ceiling reaches the encoder: its next report is under it.
    viewer.sendControl({ maxBitrate: 3_000_000, type: 'quality' });
    await until(() => of('encoder').some((message) => message.bitrate <= 3_000_000), 5000);

    // Allowed now: the windows are listed, and one of them can be streamed on its own.
    const listed = of('windows').length;
    viewer.sendControl({ type: 'list-windows' });
    await until(() => of('windows').length > listed);
    const windows = of('windows').at(-1)!.windows;
    expect(windows.length).toBeGreaterThan(0);
    const target = windows[0];
    // Counted before selecting: the window's first keyframe may come with its `selected`.
    const keysBefore = units.filter((unit) => unit.key).length;
    viewer.sendControl({ source: { kind: 'window', windowId: target.id }, type: 'select' });
    await until(() => of('selected').some((message) => message.source.kind === 'window'));
    // Asked once per session: switching sources does not ask again.
    expect(tool!.events.filter((event) => event.type === 'consent-asked')).toHaveLength(1);
    await until(() => units.filter((unit) => unit.key).length > keysBefore);
    await until(() =>
      tool!.events.some((event) => event.type === 'publishing' && event.kind === 'window'),
    );

    // A window's input lands in global points, inside where the window is.
    const pointers = tool!.events.filter((event) => event.type === 'pointer-applied').length;
    viewer.sendInput({ t: 'mouse-move', x: 0.5, y: 0.5 });
    await until(
      () => tool!.events.filter((event) => event.type === 'pointer-applied').length > pointers,
    );
    expect(tool!.events.filter((event) => event.type === 'pointer-applied').at(-1)).toMatchObject({
      global: true,
    });

    // Only the desktop and its windows stream here.
    viewer.sendControl({ source: { kind: 'simulator', udid: 'X' }, type: 'select' });
    await until(() => of('error').some((message) => message.code === 'source_unavailable'));
  }, 40_000);

  it('streams nothing when the person at the Mac says no', async (ctx) => {
    const { audio, of, screenRecording, units, viewer } = await connect({
      LOBEHUB_LOOPBACK_CONSENT: 'deny',
    });
    if (!screenRecording) ctx.skip();
    viewer.sendControl({ source: { kind: 'display' }, type: 'select' });
    await until(() => of('error').some((message) => message.code === 'consent_denied'));
    expect(of('consent').map((message) => message.state)).toEqual(['pending', 'denied']);
    expect(of('selected')).toEqual([]);
    viewer.sendControl({ type: 'list-windows' });
    await until(() => of('windows').length > 0);
    expect(of('windows')[0].windows).toEqual([]);
    expect(units.filter((unit) => unit.key)).toEqual([]);
    expect(audio.packets).toBe(0);
    // The password is the desktop's key: a viewer not shown the desktop may not type it.
    viewer.sendControl({ password: 'hunter2', type: 'unlock' });
    await until(() => of('unlock-result').length > 0);
    expect(of('unlock-result')[0].outcome).toBe('not_allowed');
  }, 20_000);
});
