import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { ControlMessage, FileTransferUpdate } from '@lobechat/electron-client-ipc/streaming';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { ClipboardClient } from '../../clipboard/endpoints';
import { FileSender } from '../../files/sender';
import { ViewerSession } from '../../transport/viewerSession';
import { loopbackAvailable, startLoopback, takeCaptureLock, until } from './swiftLoopback';

// The Swift publisher's clipboard and files channels against the Electron viewer's own clients. The
// tool keeps to a private pasteboard, a temporary Downloads and a recorded drop.

let tool: ReturnType<typeof startLoopback> | undefined;
let viewer: ViewerSession | undefined;
let dir: string | undefined;
afterEach(() => {
  viewer?.close();
  tool?.kill();
  if (dir) rmSync(dir, { force: true, recursive: true });
});

const text = (value: string) => ({
  bytes: new TextEncoder().encode(value),
  mime: 'text/plain' as const,
});

let releaseCapture: (() => void) | undefined;
beforeAll(async () => {
  releaseCapture = await takeCaptureLock();
}, 130_000);
afterAll(() => releaseCapture?.());

describe.skipIf(!loopbackAvailable)('Swift publisher clipboard and files ↔ Electron viewer', () => {
  it('passes the clipboard both ways, syncs copies, saves dropped files and places them', async (ctx) => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'lh-native-files-'));
    const downloads = path.join(dir, 'Downloads');
    tool = startLoopback(['--desktop'], { LOBEHUB_LOOPBACK_DOWNLOADS: downloads });
    const ready = await tool.waitFor('ready');
    if (ready.screenRecording !== true) ctx.skip();

    const control: ControlMessage[] = [];
    const synced: Array<{ text?: string; visit: number }> = [];
    const updates: FileTransferUpdate[] = [];
    let open = false;
    // eslint-disable-next-line prefer-const
    let clipboard: ClipboardClient;
    // eslint-disable-next-line prefer-const
    let files: FileSender;
    viewer = new ViewerSession({
      iceServers: [],
      onAccessUnit: () => {},
      onClipboard: (raw) => clipboard.onMessage(raw as never),
      onControl: (message) => control.push(message),
      onControlOpen: () => {
        open = true;
      },
      onFiles: (raw) => files.onMessage(raw as never),
      signaling: tool.signaling,
    });
    clipboard = new ClipboardClient({
      onSynced: (content, visit) =>
        synced.push({ text: content && new TextDecoder().decode(content.bytes), visit }),
      send: (wire) => viewer!.sendClipboard(wire),
      timeoutMs: 5000,
    });
    files = new FileSender({
      available: () => viewer!.filesOpen,
      onUpdate: (update) => updates.push(update),
      send: (wire) => viewer!.sendFiles(wire),
    });
    await until(() => open);
    viewer.sendControl({
      decoders: { h264: true, hevc: false },
      protocol: 1,
      type: 'hello',
      viewerName: 'Interop',
    });

    // Nothing is shared before the person at the Mac allowed the desktop.
    await expect(clipboard.get()).rejects.toThrow('Nothing is being streamed yet.');
    const early = path.join(dir, 'early.txt');
    writeFileSync(early, 'too soon');
    files.add(1, early);
    await until(() => updates.some((update) => update.id === 1 && update.state === 'failed'));
    expect(updates.find((update) => update.id === 1)).toMatchObject({ reason: 'not_allowed' });

    viewer.sendControl({ source: { kind: 'display' }, type: 'select' });
    await until(() => control.some((message) => message.type === 'selected'));

    // Viewer → Mac and back, also across several chunks.
    await clipboard.put(text('hello native'));
    expect(new TextDecoder().decode((await clipboard.get())!.bytes)).toBe('hello native');
    const long = 'x'.repeat(40 * 1024) + '✓';
    await clipboard.put(text(long));
    expect(new TextDecoder().decode((await clipboard.get())!.bytes)).toBe(long);

    // Sync: what is copied on the Mac during the visit arrives on its own.
    await clipboard.setSync(true, 1);
    tool.send({ command: { text: 'copied over there', type: 'copy' } });
    await until(() => synced.length > 0, 5000);
    expect(synced[0]).toEqual({ text: 'copied over there', visit: 1 });
    await clipboard.setSync(false, 1);

    // A dropped file lands in Downloads under its own name, a second one beside it.
    const report = path.join(dir, 'report.txt');
    writeFileSync(report, 'quarterly numbers');
    files.add(2, report, 7);
    await until(() => updates.some((update) => update.id === 2 && update.state === 'done'));
    expect(readFileSync(path.join(downloads, 'report.txt'), 'utf8')).toBe('quarterly numbers');
    files.add(3, report, 7);
    await until(() => updates.some((update) => update.id === 3 && update.state === 'done'));
    expect(readFileSync(path.join(downloads, 'report 2.txt'), 'utf8')).toBe('quarterly numbers');

    // Let go over the picture: the batch is dropped where the viewer let go.
    viewer.sendControl({ type: 'drop-hover', x: 0.5, y: 0.5 });
    await until(() => control.some((message) => message.type === 'drop-target'));
    expect(control.find((message) => message.type === 'drop-target')).toMatchObject({
      droppable: true,
    });
    files.place(7, { x: 0.5, y: 0.5 });
    const placed = await tool.waitFor('placed');
    expect(placed.files).toEqual(['report.txt', 'report 2.txt']);
    await until(() => updates.some((update) => update.state === 'done' && 'placedIn' in update));
    expect(updates.find((update) => 'placedIn' in update)).toMatchObject({ placedIn: 'Recorder' });

    files.reveal(2);
    expect((await tool.waitFor('revealed')).file).toBe('report.txt');
  }, 40_000);
});
