import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { promisify } from 'node:util';

import { type AuvRunCommandResult } from '../computerUse';
import {
  assertSafeString,
  clamp,
  describeAuvFailure,
  extractCaptureMeta,
  extractTextMatches,
  isPrintableAscii,
  parsePermissions,
  pickMirrorWindow,
} from './parsers';
import {
  IPHONE_MIRRORING_APP_PATH,
  IPHONE_MIRRORING_BUNDLE_ID,
  type IphoneMirrorHost,
  type PhoneMirrorActionResult,
  type PhoneMirrorCaptureMeta,
  type PhoneMirrorConnectParams,
  type PhoneMirrorConnectResult,
  type PhoneMirrorObserveParams,
  type PhoneMirrorObserveResult,
  type PhoneMirrorOpenAppParams,
  type PhoneMirrorOpenAppResult,
  type PhoneMirrorPressShortcutParams,
  type PhoneMirrorPressShortcutResult,
  type PhoneMirrorShortcut,
  type PhoneMirrorStatusResult,
  type PhoneMirrorSwipeDistance,
  type PhoneMirrorSwipeParams,
  type PhoneMirrorSwipeResult,
  type PhoneMirrorTakeoverParams,
  type PhoneMirrorTakeoverResult,
  type PhoneMirrorTapParams,
  type PhoneMirrorTapResult,
  type PhoneMirrorTextMatch,
  type PhoneMirrorTypeTextParams,
  type PhoneMirrorTypeTextResult,
  type PhoneMirrorWindowInfo,
  type PhoneUseApiName,
} from './types';

export * from './types';

const execFileAsync = promisify(execFile);

const SHORTCUT_KEYS: Record<PhoneMirrorShortcut, string[]> = {
  app_switcher: ['cmd', '2'],
  backspace: ['backspace'],
  enter: ['return'],
  escape: ['escape'],
  home: ['cmd', '1'],
  spotlight: ['cmd', '3'],
};

const SCROLL_DELTAS: Record<PhoneMirrorSwipeDistance, number> = {
  long: 840,
  medium: 520,
  short: 260,
};

const DRAG_SPANS: Record<PhoneMirrorSwipeDistance, number> = {
  long: 0.62,
  medium: 0.44,
  short: 0.24,
};

const MAX_TEXT_LENGTH = 4000;
const MAX_APP_NAME_LENGTH = 120;
const DEFAULT_CONNECT_TIMEOUT_MS = 8000;
const CONNECT_POLL_INTERVAL_MS = 500;
const POST_ACTION_SETTLE_MS = 350;

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const defaultAppExists = async (appPath: string): Promise<boolean> => {
  try {
    await access(appPath);
    return true;
  } catch {
    return false;
  }
};

const defaultLaunchMirrorApp = async (bundleId: string): Promise<void> => {
  await execFileAsync('open', ['-b', bundleId], { timeout: 15_000, windowsHide: true });
};

export const createIphoneMirrorRuntime = (host: IphoneMirrorHost) => {
  const platform = host.platform ?? process.platform;
  const appExists = host.appExists ?? defaultAppExists;
  const launchMirrorApp = host.launchMirrorApp ?? defaultLaunchMirrorApp;
  const sleep = host.sleep ?? defaultSleep;

  const invokeAuv = async (argv: string[]): Promise<AuvRunCommandResult> =>
    host.runAuv(['invoke', ...argv]);

  const findMirrorWindow = async (): Promise<PhoneMirrorWindowInfo | undefined> => {
    const res = await invokeAuv(['window.list', '--no-overlay']);
    if (res.exitCode !== 0) {
      throw new Error(describeAuvFailure(res, 'Failed to list windows'));
    }
    return pickMirrorWindow(res.output);
  };

  const captureMirrorWindow = async (): Promise<PhoneMirrorCaptureMeta> => {
    const res = await invokeAuv([
      'window.capture',
      '--target',
      IPHONE_MIRRORING_BUNDLE_ID,
      '--no-overlay',
    ]);
    if (res.exitCode !== 0) {
      throw new Error(describeAuvFailure(res, 'Failed to capture iPhone Mirroring window'));
    }
    return extractCaptureMeta(res.output);
  };

  const activateMirrorApp = async (): Promise<void> => {
    const res = await invokeAuv([
      'application.activate',
      '--target',
      IPHONE_MIRRORING_BUNDLE_ID,
      '--no-overlay',
    ]);
    if (res.exitCode !== 0) {
      throw new Error(describeAuvFailure(res, 'Failed to focus iPhone Mirroring'));
    }
  };

  const requireReadyWindow = async (): Promise<PhoneMirrorWindowInfo> => {
    if (platform !== 'darwin') {
      throw new Error('iPhone Mirroring is only supported on macOS 15+.');
    }
    const window = await findMirrorWindow();
    if (!window) {
      throw new Error(
        'iPhone Mirroring window is not open. Call connect() first or open "iPhone Mirroring" on your Mac.',
      );
    }
    return window;
  };

  const getStatus = async (): Promise<PhoneMirrorActionResult<PhoneMirrorStatusResult>> => {
    if (platform !== 'darwin') {
      return {
        action: 'getStatus',
        data: {
          available: false,
          backend: 'iphone-mirror',
          bundleId: IPHONE_MIRRORING_BUNDLE_ID,
          missingPermissions: [],
          nextStep: 'iPhone Mirroring requires macOS 15 or later with Apple iPhone Mirroring.',
          platform,
          status: 'unsupported_platform',
        },
        ok: true,
      };
    }

    const installed = await appExists(IPHONE_MIRRORING_APP_PATH);
    if (!installed) {
      return {
        action: 'getStatus',
        data: {
          available: false,
          backend: 'iphone-mirror',
          bundleId: IPHONE_MIRRORING_BUNDLE_ID,
          missingPermissions: [],
          nextStep:
            'Apple iPhone Mirroring.app was not found in /System/Applications. Upgrade to macOS 15+ in a supported region.',
          platform,
          status: 'unsupported_platform',
        },
        ok: true,
      };
    }

    const probeRes = await invokeAuv(['permission.probe', '--no-overlay']);
    if (probeRes.exitCode !== 0) {
      return {
        action: 'getStatus',
        error: describeAuvFailure(probeRes, 'Failed to probe macOS permissions'),
        ok: false,
      };
    }

    const { missing, permissions } = parsePermissions(probeRes.output);
    if (missing.length > 0) {
      return {
        action: 'getStatus',
        data: {
          available: false,
          backend: 'iphone-mirror',
          bundleId: IPHONE_MIRRORING_BUNDLE_ID,
          missingPermissions: missing,
          nextStep: `Grant macOS ${missing.join(' and ')} permission(s) to LobeHub in System Settings > Privacy & Security, then retry getStatus.`,
          permissions,
          platform,
          status: 'permissions_missing',
        },
        missingPermissions: missing,
        ok: true,
      };
    }

    const window = await findMirrorWindow();
    if (!window) {
      return {
        action: 'getStatus',
        data: {
          available: true,
          backend: 'iphone-mirror',
          bundleId: IPHONE_MIRRORING_BUNDLE_ID,
          missingPermissions: [],
          nextStep:
            'Permissions are granted, but iPhone Mirroring is not currently open. Call connect() to launch it.',
          permissions,
          platform,
          status: 'mirror_not_running',
        },
        ok: true,
      };
    }

    return {
      action: 'getStatus',
      data: {
        available: true,
        backend: 'iphone-mirror',
        bundleId: IPHONE_MIRRORING_BUNDLE_ID,
        missingPermissions: [],
        nextStep:
          'iPhone Mirroring window is visible. Call observe() to capture the current iPhone screen before acting.',
        permissions,
        platform,
        status: 'ready',
        window,
      },
      ok: true,
    };
  };

  const connect = async (
    params: PhoneMirrorConnectParams = {},
  ): Promise<PhoneMirrorActionResult<PhoneMirrorConnectResult>> => {
    const statusRes = await getStatus();
    if (!statusRes.ok || !statusRes.data) {
      return { action: 'connect', error: statusRes.error || 'Failed to check status', ok: false };
    }

    const current = statusRes.data;
    if (current.status === 'unsupported_platform' || current.status === 'permissions_missing') {
      return {
        action: 'connect',
        data: {
          backend: 'iphone-mirror',
          launched: false,
          missingPermissions: current.missingPermissions,
          nextStep: current.nextStep,
          status: current.status,
        },
        missingPermissions: current.missingPermissions,
        ok: true,
      };
    }

    let window = current.window;
    let launched = false;

    if (!window) {
      if (params.launchIfClosed === false) {
        return {
          action: 'connect',
          data: {
            backend: 'iphone-mirror',
            launched: false,
            nextStep: 'Open "iPhone Mirroring" on your Mac, then call connect() again.',
            status: 'mirror_not_running',
          },
          ok: true,
        };
      }

      await launchMirrorApp(IPHONE_MIRRORING_BUNDLE_ID);
      launched = true;

      const deadline =
        Date.now() + clamp(params.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS, 1000, 30_000);
      while (Date.now() < deadline) {
        await sleep(CONNECT_POLL_INTERVAL_MS);
        window = await findMirrorWindow();
        if (window) break;
      }

      if (!window) {
        return {
          action: 'connect',
          data: {
            backend: 'iphone-mirror',
            launched: true,
            nextStep:
              'Launched iPhone Mirroring, but its window did not appear in time. Complete Touch ID / Mac authentication if prompted, keep the iPhone locked nearby, then call observe().',
            status: 'mirror_not_running',
          },
          ok: true,
        };
      }
    }

    await activateMirrorApp();
    await sleep(250);
    const capture = await captureMirrorWindow();

    return {
      action: 'connect',
      data: {
        backend: 'iphone-mirror',
        capture,
        launched,
        nextStep: capture.screenshotPath
          ? 'Inspect capture.screenshotPath with readFile to confirm the iPhone screen is live (not waiting for Touch ID, password, or "iPhone in Use"). If authentication is required, call requestUserTakeover.'
          : 'iPhone Mirroring is active. Call observe() to inspect the screen.',
        status: 'connected',
        window,
      },
      ok: true,
    };
  };

  const observe = async (
    params: PhoneMirrorObserveParams = {},
  ): Promise<PhoneMirrorActionResult<PhoneMirrorObserveResult>> => {
    const window = await requireReadyWindow();
    const capture = await captureMirrorWindow();
    let matches: PhoneMirrorTextMatch[] | undefined;

    if (params.findText !== undefined) {
      const query = assertSafeString(params.findText, 'findText', 200);
      const ocrRes = await invokeAuv([
        'window.findText',
        query,
        '--target',
        IPHONE_MIRRORING_BUNDLE_ID,
        '--no-overlay',
      ]);
      matches =
        ocrRes.exitCode === 0
          ? extractTextMatches(ocrRes.output, capture.windowFrame ?? window.frame)
          : [];
    }

    return {
      action: 'observe',
      data: {
        backend: 'iphone-mirror',
        capture,
        ...(matches !== undefined && { matches }),
        nextStep: capture.screenshotPath
          ? 'Inspect capture.screenshotPath with readFile. Use normalized window coordinates (0..1) or tap({ text }) for the next interaction.'
          : 'No screenshot artifact path returned; verify Screen Recording permission.',
        window,
      },
      ok: true,
    };
  };

  const pressShortcut = async (
    params: PhoneMirrorPressShortcutParams,
  ): Promise<PhoneMirrorActionResult<PhoneMirrorPressShortcutResult>> => {
    const keys = SHORTCUT_KEYS[params.shortcut];
    if (!keys) throw new Error(`Unsupported shortcut: ${String(params.shortcut)}`);

    const window = await requireReadyWindow();
    const res = await invokeAuv([
      'input.pressKeys',
      ...keys,
      '--target',
      `app:${IPHONE_MIRRORING_BUNDLE_ID}`,
      '--input-policy',
      'foreground-preferred',
    ]);
    if (res.exitCode !== 0) {
      return {
        action: 'pressShortcut',
        error: describeAuvFailure(res, `Failed to press shortcut ${params.shortcut}`),
        ok: false,
      };
    }

    let capture: PhoneMirrorCaptureMeta | undefined;
    if (params.captureAfter) {
      await sleep(POST_ACTION_SETTLE_MS);
      capture = await captureMirrorWindow();
    }

    return {
      action: 'pressShortcut',
      data: {
        backend: 'iphone-mirror',
        ...(capture && { capture }),
        keys,
        nextStep: capture?.screenshotPath
          ? 'Inspect capture.screenshotPath with readFile to verify the screen state.'
          : 'Shortcut sent. Call observe() when you need to inspect the updated screen.',
        shortcut: params.shortcut,
        window,
      },
      ok: true,
    };
  };

  const typeText = async (
    params: PhoneMirrorTypeTextParams,
  ): Promise<PhoneMirrorActionResult<PhoneMirrorTypeTextResult>> => {
    const text = assertSafeString(params.text, 'text', MAX_TEXT_LENGTH);
    const window = await requireReadyWindow();
    await activateMirrorApp();

    const preferredMethod = params.method ?? 'auto';
    const methodUsed: 'paste' | 'type' =
      preferredMethod === 'paste' || preferredMethod === 'type'
        ? preferredMethod
        : isPrintableAscii(text) && !text.includes('\n')
          ? 'type'
          : 'paste';

    const command = methodUsed === 'paste' ? 'input.pasteText' : 'input.typeText';
    const typeRes = await invokeAuv([
      command,
      text,
      '--target',
      `app:${IPHONE_MIRRORING_BUNDLE_ID}`,
      '--input-policy',
      'foreground-preferred',
    ]);
    if (typeRes.exitCode !== 0) {
      return {
        action: 'typeText',
        error: describeAuvFailure(typeRes, `Failed to enter text via ${command}`),
        ok: false,
      };
    }

    if (params.submit) {
      await sleep(150);
      const enterRes = await invokeAuv([
        'input.pressKeys',
        'return',
        '--target',
        `app:${IPHONE_MIRRORING_BUNDLE_ID}`,
        '--input-policy',
        'foreground-preferred',
      ]);
      if (enterRes.exitCode !== 0) {
        return {
          action: 'typeText',
          error: describeAuvFailure(enterRes, 'Text was entered, but pressing Return failed'),
          ok: false,
        };
      }
    }

    let capture: PhoneMirrorCaptureMeta | undefined;
    if (params.captureAfter) {
      await sleep(POST_ACTION_SETTLE_MS);
      capture = await captureMirrorWindow();
    }

    return {
      action: 'typeText',
      data: {
        backend: 'iphone-mirror',
        ...(capture && { capture }),
        length: text.length,
        methodUsed,
        nextStep:
          'Text input sent. Call observe() to verify the entered text in the iPhone field (if Continuity clipboard blocked paste, retry with method="type" or ask user).',
        submitted: Boolean(params.submit),
        window,
      },
      ok: true,
    };
  };

  const openApp = async (
    params: PhoneMirrorOpenAppParams,
  ): Promise<PhoneMirrorActionResult<PhoneMirrorOpenAppResult>> => {
    const appName = assertSafeString(params.appName, 'appName', MAX_APP_NAME_LENGTH).trim();
    if (!appName || appName.includes('\n') || appName.includes('\r')) {
      throw new Error('appName must be a non-empty single-line app name');
    }

    const window = await requireReadyWindow();
    await activateMirrorApp();

    const spotlightRes = await invokeAuv([
      'input.pressKeys',
      ...SHORTCUT_KEYS.spotlight,
      '--target',
      `app:${IPHONE_MIRRORING_BUNDLE_ID}`,
      '--input-policy',
      'foreground-preferred',
    ]);
    if (spotlightRes.exitCode !== 0) {
      return {
        action: 'openApp',
        error: describeAuvFailure(spotlightRes, 'Failed to open iPhone Spotlight (Cmd+3)'),
        ok: false,
      };
    }

    await sleep(450);

    const preferredMethod = params.method ?? 'auto';
    const methodUsed: 'paste' | 'type' =
      preferredMethod === 'paste' || preferredMethod === 'type'
        ? preferredMethod
        : isPrintableAscii(appName)
          ? 'type'
          : 'paste';
    const inputCmd = methodUsed === 'paste' ? 'input.pasteText' : 'input.typeText';

    const inputRes = await invokeAuv([
      inputCmd,
      appName,
      '--target',
      `app:${IPHONE_MIRRORING_BUNDLE_ID}`,
      '--input-policy',
      'foreground-preferred',
    ]);
    if (inputRes.exitCode !== 0) {
      return {
        action: 'openApp',
        error: describeAuvFailure(inputRes, `Failed to type "${appName}" into Spotlight`),
        ok: false,
      };
    }

    await sleep(400);

    const launchRes = await invokeAuv([
      'input.pressKeys',
      'return',
      '--target',
      `app:${IPHONE_MIRRORING_BUNDLE_ID}`,
      '--input-policy',
      'foreground-preferred',
    ]);
    if (launchRes.exitCode !== 0) {
      return {
        action: 'openApp',
        error: describeAuvFailure(launchRes, 'Failed to confirm Spotlight launch with Return'),
        ok: false,
      };
    }

    await sleep(clamp(params.settleMs ?? 900, 200, 5000));
    const capture = await captureMirrorWindow();

    return {
      action: 'openApp',
      data: {
        appName,
        backend: 'iphone-mirror',
        capture,
        methodUsed,
        nextStep: capture.screenshotPath
          ? 'Inspect capture.screenshotPath with readFile to confirm the requested app opened. If Spotlight results are still shown, tap the matching app icon.'
          : 'App launch sequence finished. Call observe() to inspect the screen.',
        window,
      },
      ok: true,
    };
  };

  const tap = async (
    params: PhoneMirrorTapParams,
  ): Promise<PhoneMirrorActionResult<PhoneMirrorTapResult>> => {
    const window = await requireReadyWindow();
    const inputPolicy = params.inputPolicy ?? 'foreground-preferred';
    const clickArgs = params.doubleTap ? ['--click-count', '2'] : [];

    if (params.text !== undefined) {
      const text = assertSafeString(params.text, 'text', 200);
      const index = params.index ?? 0;
      if (!Number.isInteger(index) || index < 0 || index > 50) {
        throw new Error('index must be an integer between 0 and 50');
      }

      const res = await invokeAuv([
        'window.clickText',
        text,
        '--target',
        IPHONE_MIRRORING_BUNDLE_ID,
        '--index',
        String(index),
        '--input-policy',
        inputPolicy,
        ...clickArgs,
      ]);
      if (res.exitCode !== 0) {
        return {
          action: 'tap',
          error: describeAuvFailure(res, `Failed to tap text "${text}"`),
          ok: false,
        };
      }

      let capture: PhoneMirrorCaptureMeta | undefined;
      if (params.captureAfter) {
        await sleep(POST_ACTION_SETTLE_MS);
        capture = await captureMirrorWindow();
      }

      return {
        action: 'tap',
        data: {
          backend: 'iphone-mirror',
          ...(capture && { capture }),
          method: 'ocr_text',
          nextStep: capture?.screenshotPath
            ? 'Inspect capture.screenshotPath with readFile to verify the tap result.'
            : 'Tap sent via OCR text match. Call observe() when you need to inspect the result.',
          target: { index, text },
          window,
        },
        ok: true,
      };
    }

    if (typeof params.x !== 'number' || typeof params.y !== 'number') {
      throw new Error('Provide either text or numeric x and y coordinates for tap');
    }
    if (!Number.isFinite(params.x) || !Number.isFinite(params.y)) {
      throw new Error('x and y coordinates must be finite numbers');
    }

    const useNormalized =
      params.normalized !== undefined
        ? params.normalized
        : params.x >= 0 && params.x <= 1 && params.y >= 0 && params.y <= 1;

    if (useNormalized && (params.x < 0 || params.x > 1 || params.y < 0 || params.y > 1)) {
      throw new Error('Normalized x and y coordinates must be within 0..1');
    }

    const res = await invokeAuv([
      'input.clickPoint',
      String(params.x),
      String(params.y),
      '--target',
      `app:${IPHONE_MIRRORING_BUNDLE_ID}`,
      '--relative-to',
      'window',
      ...(useNormalized ? ['--normalized'] : []),
      '--input-policy',
      inputPolicy,
      ...clickArgs,
    ]);
    if (res.exitCode !== 0) {
      return {
        action: 'tap',
        error: describeAuvFailure(res, `Failed to tap point (${params.x}, ${params.y})`),
        ok: false,
      };
    }

    let capture: PhoneMirrorCaptureMeta | undefined;
    if (params.captureAfter) {
      await sleep(POST_ACTION_SETTLE_MS);
      capture = await captureMirrorWindow();
    }

    return {
      action: 'tap',
      data: {
        backend: 'iphone-mirror',
        ...(capture && { capture }),
        method: 'point',
        nextStep: capture?.screenshotPath
          ? 'Inspect capture.screenshotPath with readFile to verify the tap result.'
          : 'Tap sent. Call observe() when you need to inspect the result.',
        target: { normalized: useNormalized, x: params.x, y: params.y },
        window,
      },
      ok: true,
    };
  };

  const swipe = async (
    params: PhoneMirrorSwipeParams,
  ): Promise<PhoneMirrorActionResult<PhoneMirrorSwipeResult>> => {
    const { direction } = params;
    if (!['up', 'down', 'left', 'right'].includes(direction)) {
      throw new Error(`Invalid swipe direction: ${String(direction)}`);
    }
    const distance: PhoneMirrorSwipeDistance = params.distance ?? 'medium';
    if (!(distance in SCROLL_DELTAS)) {
      throw new Error(`Invalid swipe distance: ${String(distance)}`);
    }

    const window = await requireReadyWindow();
    const anchorX = clamp(params.x ?? 0.5, 0.1, 0.9);
    const anchorY = clamp(params.y ?? 0.5, 0.15, 0.85);
    const durationMs = clamp(params.durationMs ?? 350, 80, 3000);

    const modeUsed: 'scroll' | 'drag' =
      params.mode === 'scroll' || params.mode === 'drag'
        ? params.mode
        : direction === 'up' || direction === 'down'
          ? 'scroll'
          : 'drag';

    if (modeUsed === 'scroll') {
      const magnitude = SCROLL_DELTAS[distance];
      const dy = direction === 'up' ? magnitude : direction === 'down' ? -magnitude : 0;
      const dx = direction === 'left' ? magnitude : direction === 'right' ? -magnitude : 0;

      const res = await invokeAuv([
        'window.scroll',
        String(anchorX),
        String(anchorY),
        '--normalized',
        '--dx',
        String(dx),
        '--dy',
        String(dy),
        '--duration-ms',
        String(durationMs),
        '--easing',
        'ease-out',
        '--target',
        `app:${IPHONE_MIRRORING_BUNDLE_ID}`,
        '--input-policy',
        'foreground-preferred',
      ]);
      if (res.exitCode !== 0) {
        return {
          action: 'swipe',
          error: describeAuvFailure(res, `Failed to scroll ${direction}`),
          ok: false,
        };
      }
    } else {
      await activateMirrorApp();
      const half = DRAG_SPANS[distance] / 2;

      let startNormX = anchorX;
      let startNormY = anchorY;
      let endNormX = anchorX;
      let endNormY = anchorY;

      if (direction === 'up') {
        startNormY = clamp(anchorY + half, 0.15, 0.88);
        endNormY = clamp(anchorY - half, 0.12, 0.85);
      } else if (direction === 'down') {
        startNormY = clamp(anchorY - half, 0.15, 0.85);
        endNormY = clamp(anchorY + half, 0.18, 0.88);
      } else if (direction === 'left') {
        startNormX = clamp(anchorX + half, 0.15, 0.9);
        endNormX = clamp(anchorX - half, 0.1, 0.85);
      } else {
        startNormX = clamp(anchorX - half, 0.1, 0.85);
        endNormX = clamp(anchorX + half, 0.15, 0.9);
      }

      const sx = Math.round(window.frame.x + startNormX * window.frame.width);
      const sy = Math.round(window.frame.y + startNormY * window.frame.height);
      const ex = Math.round(window.frame.x + endNormX * window.frame.width);
      const ey = Math.round(window.frame.y + endNormY * window.frame.height);

      const res = await invokeAuv([
        'input.dragMouse',
        String(sx),
        String(sy),
        String(ex),
        String(ey),
        '--duration-ms',
        String(durationMs),
      ]);
      if (res.exitCode !== 0) {
        return {
          action: 'swipe',
          error: describeAuvFailure(res, `Failed to drag swipe ${direction}`),
          ok: false,
        };
      }
    }

    let capture: PhoneMirrorCaptureMeta | undefined;
    if (params.captureAfter) {
      await sleep(POST_ACTION_SETTLE_MS);
      capture = await captureMirrorWindow();
    }

    return {
      action: 'swipe',
      data: {
        backend: 'iphone-mirror',
        ...(capture && { capture }),
        direction,
        distance,
        modeUsed,
        nextStep: capture?.screenshotPath
          ? 'Inspect capture.screenshotPath with readFile to verify scroll/swipe progress.'
          : 'Swipe gesture sent. Call observe() to inspect the updated screen.',
        window,
      },
      ok: true,
    };
  };

  const requestUserTakeover = async (
    params: PhoneMirrorTakeoverParams,
  ): Promise<PhoneMirrorActionResult<PhoneMirrorTakeoverResult>> => {
    const instructions = assertSafeString(params.instructions, 'instructions', 1000);
    return {
      action: 'requestUserTakeover',
      data: {
        backend: 'iphone-mirror',
        instructions,
        nextStep:
          'Stop calling phone actions and ask the user to complete this step manually on their Mac/iPhone, then wait for them to reply before calling observe().',
        reason: params.reason ?? 'other',
        status: 'awaiting_user_takeover',
      },
      ok: true,
    };
  };

  const dispatch = async (
    apiName: PhoneUseApiName,
    args: Record<string, unknown> = {},
  ): Promise<PhoneMirrorActionResult> => {
    try {
      switch (apiName) {
        case 'getStatus': {
          return await getStatus();
        }
        case 'connect': {
          return await connect(args as unknown as PhoneMirrorConnectParams);
        }
        case 'observe': {
          return await observe(args as unknown as PhoneMirrorObserveParams);
        }
        case 'openApp': {
          return await openApp(args as unknown as PhoneMirrorOpenAppParams);
        }
        case 'tap': {
          return await tap(args as unknown as PhoneMirrorTapParams);
        }
        case 'swipe': {
          return await swipe(args as unknown as PhoneMirrorSwipeParams);
        }
        case 'typeText': {
          return await typeText(args as unknown as PhoneMirrorTypeTextParams);
        }
        case 'pressShortcut': {
          return await pressShortcut(args as unknown as PhoneMirrorPressShortcutParams);
        }
        case 'requestUserTakeover': {
          return await requestUserTakeover(args as unknown as PhoneMirrorTakeoverParams);
        }
        default: {
          return {
            action: apiName,
            error: `Unsupported phone-use action: ${String(apiName)}`,
            ok: false,
          };
        }
      }
    } catch (error) {
      return {
        action: apiName,
        error: error instanceof Error ? error.message : String(error),
        ok: false,
      };
    }
  };

  return {
    connect,
    dispatch,
    getStatus,
    observe,
    openApp,
    pressShortcut,
    requestUserTakeover,
    swipe,
    tap,
    typeText,
  };
};

export const toPhoneUseToolOutput = (result: PhoneMirrorActionResult) => ({
  content: JSON.stringify(result),
  ...(result.ok ? {} : { error: result.error || `Phone Use action "${result.action}" failed` }),
  state: result,
  success: result.ok,
});
