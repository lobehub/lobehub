import { describe, expect, it, vi } from 'vitest';

import { type AuvRunCommandResult } from '../computerUse';
import {
  createIphoneMirrorRuntime,
  IPHONE_MIRRORING_BUNDLE_ID,
  toPhoneUseToolOutput,
} from './index';

const makeAuvResult = (
  argv: string[],
  output: unknown,
  exitCode = 0,
  stderr?: string,
): AuvRunCommandResult => ({
  argv,
  exitCode,
  output,
  ...(stderr && { stderr }),
});

const MIRROR_WINDOW_RAW = {
  app_name: 'iPhone Mirroring',
  application_id: IPHONE_MIRRORING_BUNDLE_ID,
  frame: { origin: { x: 100, y: 80 }, size: { height: 760, width: 360 } },
  is_visible: true,
  reference: { id: '4242' },
  state: { is_focused: true, is_minimized: false, is_visible: true },
  title: 'iPhone Mirroring',
};

const PERMISSIONS_GRANTED = {
  result: {
    accessibility: 'granted',
    automation_to_system_events: 'granted',
    screen_capture_kit: 'granted',
    screen_recording: 'granted',
  },
};

const CAPTURE_OK = {
  artifacts: [{ file_path: '/tmp/auv-capture.webp' }],
  result: {
    capture: {
      bounds: { origin: { x: 100, y: 80 }, size: { height: 760, width: 360 } },
      pixel_dimensions: { height: 1520, width: 720 },
      scale_factor: 2,
    },
  },
};

describe('createIphoneMirrorRuntime', () => {
  it('reports unsupported_platform on non-macOS', async () => {
    const runAuv = vi.fn();
    const runtime = createIphoneMirrorRuntime({ platform: 'linux', runAuv });

    const res = await runtime.getStatus();
    expect(res.ok).toBe(true);
    expect(res.data?.status).toBe('unsupported_platform');
    expect(runAuv).not.toHaveBeenCalled();
  });

  it('reports missing permissions when screen recording or accessibility is denied', async () => {
    const runAuv = vi.fn().mockResolvedValue(
      makeAuvResult(['invoke', 'permission.probe'], {
        result: {
          accessibility: 'denied',
          automation_to_system_events: 'granted',
          screen_recording: 'not_determined',
        },
      }),
    );

    const runtime = createIphoneMirrorRuntime({
      appExists: vi.fn().mockResolvedValue(true),
      platform: 'darwin',
      runAuv,
    });

    const res = await runtime.getStatus();
    expect(res.ok).toBe(true);
    expect(res.data?.status).toBe('permissions_missing');
    expect(res.missingPermissions).toEqual(['screen', 'accessibility']);
  });

  it('connects by launching iPhone Mirroring when not running and returns screenshot meta', async () => {
    let windowOpen = false;
    const launchMirrorApp = vi.fn().mockImplementation(async () => {
      windowOpen = true;
    });
    const runAuv = vi.fn().mockImplementation(async (argv: string[]) => {
      const cmd = argv[1];
      if (cmd === 'permission.probe') return makeAuvResult(argv, PERMISSIONS_GRANTED);
      if (cmd === 'window.list') {
        return makeAuvResult(argv, { result: windowOpen ? [MIRROR_WINDOW_RAW] : [] });
      }
      if (cmd === 'application.activate') return makeAuvResult(argv, { status: 'completed' });
      if (cmd === 'window.capture') return makeAuvResult(argv, CAPTURE_OK);
      throw new Error(`Unexpected command: ${cmd}`);
    });

    const runtime = createIphoneMirrorRuntime({
      appExists: vi.fn().mockResolvedValue(true),
      launchMirrorApp,
      platform: 'darwin',
      runAuv,
      sleep: vi.fn().mockResolvedValue(undefined),
    });

    const res = await runtime.connect({ timeoutMs: 2000 });
    expect(res.ok).toBe(true);
    expect(res.data?.status).toBe('connected');
    expect(res.data?.launched).toBe(true);
    expect(res.data?.capture?.screenshotPath).toBe('/tmp/auv-capture.webp');
    expect(launchMirrorApp).toHaveBeenCalledWith(IPHONE_MIRRORING_BUNDLE_ID);
  });

  it('observes window capture and computes normalized OCR match coordinates', async () => {
    const runAuv = vi.fn().mockImplementation(async (argv: string[]) => {
      const cmd = argv[1];
      if (cmd === 'window.list') return makeAuvResult(argv, { result: [MIRROR_WINDOW_RAW] });
      if (cmd === 'window.capture') return makeAuvResult(argv, CAPTURE_OK);
      if (cmd === 'window.findText') {
        return makeAuvResult(argv, {
          result: {
            matches: {
              matches: [
                {
                  bounds: { origin: { x: 250, y: 440 }, size: { height: 40, width: 60 } },
                  confidence: 0.99,
                  text: 'Settings',
                },
              ],
            },
          },
        });
      }
      throw new Error(`Unexpected command: ${cmd}`);
    });

    const runtime = createIphoneMirrorRuntime({
      platform: 'darwin',
      runAuv,
    });

    const res = await runtime.observe({ findText: 'Settings' });
    expect(res.ok).toBe(true);
    expect(res.data?.capture.screenshotPath).toBe('/tmp/auv-capture.webp');
    expect(res.data?.matches?.[0]).toMatchObject({
      normalizedCenter: { x: 0.5, y: 0.5 },
      text: 'Settings',
    });
  });

  it('opens an iPhone app via Cmd+3 Spotlight using paste for CJK app names', async () => {
    const commands: string[][] = [];
    const runAuv = vi.fn().mockImplementation(async (argv: string[]) => {
      commands.push(argv);
      const cmd = argv[1];
      if (cmd === 'window.list') return makeAuvResult(argv, { result: [MIRROR_WINDOW_RAW] });
      if (cmd === 'window.capture') return makeAuvResult(argv, CAPTURE_OK);
      return makeAuvResult(argv, { status: 'completed' });
    });

    const runtime = createIphoneMirrorRuntime({
      platform: 'darwin',
      runAuv,
      sleep: vi.fn().mockResolvedValue(undefined),
    });

    const res = await runtime.openApp({ appName: '微信' });
    expect(res.ok).toBe(true);
    expect(res.data?.methodUsed).toBe('paste');
    expect(commands).toContainEqual([
      'invoke',
      'input.pressKeys',
      'cmd',
      '3',
      '--target',
      `app:${IPHONE_MIRRORING_BUNDLE_ID}`,
      '--input-policy',
      'foreground-preferred',
    ]);
    expect(commands).toContainEqual([
      'invoke',
      'input.pasteText',
      '微信',
      '--target',
      `app:${IPHONE_MIRRORING_BUNDLE_ID}`,
      '--input-policy',
      'foreground-preferred',
    ]);
    expect(commands).toContainEqual([
      'invoke',
      'input.pressKeys',
      'return',
      '--target',
      `app:${IPHONE_MIRRORING_BUNDLE_ID}`,
      '--input-policy',
      'foreground-preferred',
    ]);
  });

  it('taps by OCR text and by normalized window coordinates', async () => {
    const commands: string[][] = [];
    const runAuv = vi.fn().mockImplementation(async (argv: string[]) => {
      commands.push(argv);
      if (argv[1] === 'window.list') return makeAuvResult(argv, { result: [MIRROR_WINDOW_RAW] });
      return makeAuvResult(argv, { status: 'completed' });
    });

    const runtime = createIphoneMirrorRuntime({ platform: 'darwin', runAuv });

    const textTap = await runtime.tap({ index: 1, text: 'Following' });
    expect(textTap.ok).toBe(true);
    expect(commands[1]).toEqual([
      'invoke',
      'window.clickText',
      'Following',
      '--target',
      IPHONE_MIRRORING_BUNDLE_ID,
      '--index',
      '1',
      '--input-policy',
      'foreground-preferred',
    ]);

    const pointTap = await runtime.tap({ doubleTap: true, x: 0.5, y: 0.25 });
    expect(pointTap.ok).toBe(true);
    expect(commands[3]).toEqual([
      'invoke',
      'input.clickPoint',
      '0.5',
      '0.25',
      '--target',
      `app:${IPHONE_MIRRORING_BUNDLE_ID}`,
      '--relative-to',
      'window',
      '--normalized',
      '--input-policy',
      'foreground-preferred',
      '--click-count',
      '2',
    ]);
  });

  it('uses smooth scroll for vertical swipes and screen-mapped drag for horizontal swipes', async () => {
    const commands: string[][] = [];
    const runAuv = vi.fn().mockImplementation(async (argv: string[]) => {
      commands.push(argv);
      if (argv[1] === 'window.list') return makeAuvResult(argv, { result: [MIRROR_WINDOW_RAW] });
      return makeAuvResult(argv, { status: 'completed' });
    });

    const runtime = createIphoneMirrorRuntime({ platform: 'darwin', runAuv });

    const upRes = await runtime.swipe({ direction: 'up', distance: 'medium' });
    expect(upRes.ok).toBe(true);
    expect(upRes.data?.modeUsed).toBe('scroll');
    expect(commands[1]).toContain('window.scroll');
    expect(commands[1]).toContain('520');

    const leftRes = await runtime.swipe({ direction: 'left', distance: 'medium' });
    expect(leftRes.ok).toBe(true);
    expect(leftRes.data?.modeUsed).toBe('drag');
    expect(commands[4]?.[1]).toBe('input.dragMouse');
  });

  it('returns structured user takeover without invoking AUV', async () => {
    const runAuv = vi.fn();
    const runtime = createIphoneMirrorRuntime({ platform: 'darwin', runAuv });

    const res = await runtime.dispatch('requestUserTakeover', {
      instructions: 'Complete Face ID / Touch ID authentication on your Mac',
      reason: 'authentication',
    });
    expect(res.ok).toBe(true);
    expect(runAuv).not.toHaveBeenCalled();

    const output = toPhoneUseToolOutput(res);
    expect(output.success).toBe(true);
    expect(JSON.parse(output.content).data.status).toBe('awaiting_user_takeover');
  });
});
