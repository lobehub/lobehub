import { describe, expect, it, vi } from 'vitest';

import { SourceError } from '../../sources/sourceManager';
import { createStreamPlatform } from '../platformStream';

const mac = {
  currentCursor: vi.fn(),
  declareUserActivity: vi.fn(),
  displayAsleep: vi.fn(),
  displayPermissions: vi.fn(),
  dropFiles: vi.fn(),
  focusWindow: vi.fn(),
  listWindows: vi.fn(),
  lockScreen: vi.fn(),
  mainDisplay: vi.fn(),
  openDisplayInput: vi.fn(),
  openDisplayStream: vi.fn(),
  openProcessAudio: vi.fn(),
  openSimulatorInput: vi.fn(),
  openSimulatorStream: vi.fn(),
  openWindowStream: vi.fn(),
  requestDisplayPermissions: vi.fn(),
  screenLocked: vi.fn(),
  tapKey: vi.fn(),
  typeText: vi.fn(),
  windowAtPoint: vi.fn(),
  windowFrame: vi.fn(),
};
const win = {
  declareUserActivity: vi.fn(() => true),
  displayAsleep: vi.fn(() => false),
  displayPermissions: vi.fn(() => ({ accessibility: true, screenRecording: true })),
  mainDisplay: vi.fn(),
  openDisplayInput: vi.fn(),
  openDisplayStream: vi.fn(),
  requestDisplayPermissions: vi.fn(() => ({ accessibility: true, screenRecording: true })),
  screenLocked: vi.fn(() => false),
};

describe('createStreamPlatform', () => {
  it('uses the Mac addon and offers every source on a Mac', () => {
    const platform = createStreamPlatform('darwin', mac as never, win as never);

    expect(platform.name).toBe('darwin');
    expect(platform.openDisplayStream).toBe(mac.openDisplayStream);
    expect(platform.listWindows).toBe(mac.listWindows);
    expect(Object.values(platform.supports).every(Boolean)).toBe(true);
    // kVK_ANSI_A
    expect(platform.keyCodeForCode('KeyA')).toBe(0x00);
  });

  it('streams the display and takes input through the Windows addon on Windows', () => {
    const platform = createStreamPlatform('win32', mac as never, win as never);

    expect(platform.name).toBe('win32');
    expect(platform.openDisplayStream).toBe(win.openDisplayStream);
    expect(platform.openDisplayInput).toBe(win.openDisplayInput);
    expect(platform.mainDisplay).toBe(win.mainDisplay);
    expect(platform.screenLocked).toBe(win.screenLocked);
    // Set-1 scan code of A
    expect(platform.keyCodeForCode('KeyA')).toBe(0x1e);
  });

  it('offers only the H.264 display on Windows, without windows, sound, clipboard, files or unlock', () => {
    const { supports } = createStreamPlatform('win32', mac as never, win as never);

    expect(supports).toEqual({
      android: false,
      audio: false,
      clipboard: false,
      cursor: false,
      files: false,
      hevc: false,
      simulators: false,
      unlock: false,
      windows: false,
    });
  });

  it('answers what Windows lacks as nothing there, never with the Mac addon', () => {
    const platform = createStreamPlatform('win32', mac as never, win as never);

    expect(platform.listWindows()).toEqual([]);
    expect(platform.windowFrame(1)).toBeNull();
    expect(platform.windowAtPoint(0, 0)).toBeNull();
    expect(platform.currentCursor()).toBeNull();
    expect(platform.focusWindow(1)).toBe(false);
    expect(() => platform.openWindowStream({} as never, {} as never)).toThrow(SourceError);
    expect(() => platform.openSimulatorStream({} as never, {} as never)).toThrow(SourceError);
    expect(() => platform.openProcessAudio({} as never, {} as never)).toThrow(SourceError);
    for (const fn of Object.values(mac)) expect(fn).not.toHaveBeenCalled();
  });

  it('turns down dropping files on Windows', async () => {
    const platform = createStreamPlatform('win32', mac as never, win as never);

    await expect(platform.dropFiles(['a.txt'], { x: 0, y: 0 })).rejects.toThrow();
  });
});
