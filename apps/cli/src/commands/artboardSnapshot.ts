import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  ARTBOARD_SNAPSHOT_MAX_CSS_HEIGHT,
  ARTBOARD_SNAPSHOT_SCALE,
  type ArtboardBoardView,
  artboardSnapshotKey,
  artboardSnapshotPath,
  type ArtboardSnapshotRecordInput,
  isArtboardHtmlPath,
  isArtboardSnapshotPath,
} from '@lobechat/types';
import WebSocket from 'ws';

import type { ArtboardFilesApi } from './artboardPush';
import { toLocalArtboardFile, writeArtboardFiles } from './artboardPush';

/** The viewport a page gets when no board shows it yet: the usual phone board. */
export const DEFAULT_SNAPSHOT_VIEWPORT = { h: 844, w: 390 } as const;

const LAUNCH_TIMEOUT_MS = 15_000;
const LOAD_TIMEOUT_MS = 20_000;
const SETTLE_MS = 600;
const OBSERVE_MS = 1000;
const WEBP_QUALITY = 82;

// ---------------------------------------------------------------------------
// Finding a browser
// ---------------------------------------------------------------------------

const isExecutable = (file: string) => {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

const onPath = (names: string[]) => {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const name of names)
    for (const dir of dirs) {
      const file = path.join(dir, name);
      if (isExecutable(file)) return file;
    }
};

/** Chromium builds Playwright downloaded, newest first. */
const playwrightChromiums = () => {
  const home = os.homedir();
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(home, 'Library/Caches/ms-playwright'),
    path.join(home, '.cache/ms-playwright'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'ms-playwright'),
  ].filter((root): root is string => !!root && fs.existsSync(root));
  const inside = [
    'chrome-mac/Chromium.app/Contents/MacOS/Chromium',
    'chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium',
    'chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    'chrome-linux/chrome',
    'chrome-linux64/chrome',
    'chrome-win/chrome.exe',
    'chrome-win64/chrome.exe',
  ];
  return roots.flatMap((root) =>
    fs
      .readdirSync(root)
      .filter((name) => /^chromium(?:_headless_shell)?-\d+$/.test(name))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
      .flatMap((name) => inside.map((file) => path.join(root, name, file))),
  );
};

/** A local Chrome or Chromium to screenshot with, or undefined when the machine has none. */
export const findChrome = (): string | undefined => {
  const fromEnv = [
    process.env.LOBEHUB_CHROME_PATH,
    process.env.CHROME_PATH,
    process.env.PUPPETEER_EXECUTABLE_PATH,
  ].find((file) => file && isExecutable(file));
  if (fromEnv) return fromEnv;

  const programFiles = [process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)']].filter(
    Boolean,
  ) as string[];
  const known =
    process.platform === 'darwin'
      ? [
          '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          '/Applications/Chromium.app/Contents/MacOS/Chromium',
          '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
          path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
        ]
      : process.platform === 'win32'
        ? programFiles.map((dir) => path.join(dir, 'Google/Chrome/Application/chrome.exe'))
        : [];
  return (
    known.find(isExecutable) ??
    onPath(['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome']) ??
    playwrightChromiums().find(isExecutable)
  );
};

// ---------------------------------------------------------------------------
// A minimal DevTools protocol client
// ---------------------------------------------------------------------------

interface CdpMessage {
  error?: { message: string };
  id?: number;
  method?: string;
  params?: any;
  result?: any;
  sessionId?: string;
}

class Cdp {
  private nextId = 1;
  private pending = new Map<number, { reject: (e: Error) => void; resolve: (v: any) => void }>();
  private listeners = new Set<(message: CdpMessage) => void>();

  constructor(private socket: WebSocket) {
    socket.on('message', (data) => {
      const message = JSON.parse(String(data)) as CdpMessage;
      if (message.id !== undefined) {
        const waiter = this.pending.get(message.id);
        if (!waiter) return;
        this.pending.delete(message.id);
        if (message.error) waiter.reject(new Error(message.error.message));
        else waiter.resolve(message.result);
        return;
      }
      for (const listener of this.listeners) listener(message);
    });
    socket.on('close', () => {
      for (const waiter of this.pending.values()) waiter.reject(new Error('browser closed'));
      this.pending.clear();
    });
  }

  static connect = (url: string) =>
    new Promise<Cdp>((resolve, reject) => {
      const socket = new WebSocket(url, { perMessageDeflate: false });
      socket.once('open', () => resolve(new Cdp(socket)));
      socket.once('error', reject);
    });

  send<T = any>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { reject, resolve });
      this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  /**
   * Wait for one event. The promise is already handled, so a timeout while the caller is still
   * awaiting something else never becomes an unhandled rejection; `cancel` drops the wait.
   */
  waitFor(method: string, sessionId: string, timeoutMs: number) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let listener: ((message: CdpMessage) => void) | undefined;
    const cancel = () => {
      if (timer) clearTimeout(timer);
      if (listener) this.listeners.delete(listener);
    };
    const promise = new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => {
        cancel();
        reject(new Error(`timed out waiting for ${method}`));
      }, timeoutMs);
      listener = (message: CdpMessage) => {
        if (message.method !== method || message.sessionId !== sessionId) return;
        cancel();
        resolve();
      };
      this.listeners.add(listener);
    });
    promise.catch(() => {});
    return { cancel, promise };
  }

  close() {
    this.socket.close();
  }
}

export interface SnapshotBrowser {
  capture: (url: string, viewport: { h: number; w: number }) => Promise<PageCapture>;
  close: () => Promise<void>;
}

export interface PageCapture {
  bytes: Buffer;
  dynamic: boolean;
  /** CSS pixel height of the image. */
  h: number;
  reasons: string[];
}

/**
 * Runs before any page script: counts what a page does after it loads, so the capture can tell a
 * still page from one that moves or reacts.
 */
const PROBE_SCRIPT = `(() => {
  const state = (window.__lhSnapshot = { frames: 0, listeners: 0, mutations: 0, watching: false });
  const interactive = new Set(['click','dblclick','input','change','submit','keydown','keyup','pointerdown','pointerup','mousedown','mouseup','touchstart','touchend','wheel']);
  const add = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, ...rest) {
    if (interactive.has(type)) state.listeners += 1;
    return add.call(this, type, ...rest);
  };
  const raf = window.requestAnimationFrame;
  window.requestAnimationFrame = function (callback) {
    if (state.watching) state.frames += 1;
    return raf.call(window, callback);
  };
  new MutationObserver((records) => {
    if (state.watching) state.mutations += records.length;
  }).observe(document, { attributes: true, characterData: true, childList: true, subtree: true });
})();`;

const READ_PAGE = `(() => {
  const state = window.__lhSnapshot || { frames: 0, listeners: 0, mutations: 0 };
  const reasons = [];
  if (document.querySelector('video, audio')) reasons.push('media');
  if (document.querySelector('canvas')) reasons.push('canvas');
  const animations = document.getAnimations ? document.getAnimations() : [];
  if (animations.some((a) => {
    const timing = a.effect && a.effect.getComputedTiming ? a.effect.getComputedTiming() : {};
    return a.playState === 'running' && (timing.iterations === Infinity || a.currentTime !== null);
  })) reasons.push('animation');
  if (state.frames > 2) reasons.push('animation-frame');
  if (state.mutations > 0) reasons.push('dom-updates');
  if (state.listeners > 0 || document.querySelector('[onclick],[oninput],[onchange],[onsubmit],[onkeydown],[onpointerdown],[ontouchstart]'))
    reasons.push('interactive');
  const root = document.documentElement;
  const height = Math.max(root.scrollHeight, document.body ? document.body.scrollHeight : 0);
  return { height, reasons };
})()`;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const readDevtoolsUrl = (child: ChildProcess) =>
  new Promise<string>((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error('browser did not start')), LAUNCH_TIMEOUT_MS);
    child.stderr?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      const match = output.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`browser exited (${code})`));
    });
  });

export const launchSnapshotBrowser = async (executable: string): Promise<SnapshotBrowser> => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-artboard-snapshot-'));
  const child = spawn(
    executable,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--hide-scrollbars',
      '--mute-audio',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  const cleanup = () => {
    if (child.exitCode === null) child.kill();
    fs.rmSync(profile, { force: true, recursive: true });
  };

  let cdp: Cdp;
  try {
    cdp = await Cdp.connect(await readDevtoolsUrl(child));
  } catch (error) {
    cleanup();
    throw error;
  }

  const capture: SnapshotBrowser['capture'] = async (url, viewport) => {
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { flatten: true, targetId });
    const send = (method: string, params: object = {}) => cdp.send(method, params, sessionId);
    try {
      await send('Page.enable');
      await send('Page.addScriptToEvaluateOnNewDocument', { source: PROBE_SCRIPT });
      await send('Emulation.setDeviceMetricsOverride', {
        deviceScaleFactor: ARTBOARD_SNAPSHOT_SCALE,
        height: viewport.h,
        // Like the board's iframe: laid out at exactly the rect width. Mobile emulation would give
        // a page without a viewport meta a 980px layout viewport.
        mobile: false,
        width: viewport.w,
      });
      const loaded = cdp.waitFor('Page.loadEventFired', sessionId, LOAD_TIMEOUT_MS);
      try {
        const navigation = await send('Page.navigate', { url });
        if (navigation.errorText) throw new Error(navigation.errorText);
      } catch (error) {
        loaded.cancel();
        throw error;
      }
      await loaded.promise;
      await send('Runtime.evaluate', {
        awaitPromise: true,
        expression: 'document.fonts ? document.fonts.ready.then(() => true) : true',
      });
      await wait(SETTLE_MS);
      await send('Runtime.evaluate', {
        expression: 'window.__lhSnapshot && (window.__lhSnapshot.watching = true)',
      });
      await wait(OBSERVE_MS);
      const { result } = await send('Runtime.evaluate', {
        expression: READ_PAGE,
        returnByValue: true,
      });
      const page = result.value as { height: number; reasons: string[] };
      const h = Math.min(
        Math.max(viewport.h, Math.ceil(page.height || 0)),
        ARTBOARD_SNAPSHOT_MAX_CSS_HEIGHT,
      );
      const shot = await send('Page.captureScreenshot', {
        captureBeyondViewport: h > viewport.h,
        clip: { height: h, scale: 1, width: viewport.w, x: 0, y: 0 },
        format: 'webp',
        quality: WEBP_QUALITY,
      });
      return {
        bytes: Buffer.from(shot.data, 'base64'),
        dynamic: page.reasons.length > 0,
        h,
        reasons: page.reasons,
      };
    } finally {
      await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    }
  };

  return {
    capture,
    close: async () => {
      await cdp.send('Browser.close').catch(() => {});
      cdp.close();
      cleanup();
    },
  };
};

// ---------------------------------------------------------------------------
// Snapshotting an artboard
// ---------------------------------------------------------------------------

export interface ArtboardSnapshotApi extends ArtboardFilesApi {
  get: {
    query: (input: { id: string }) => Promise<{
      artboard: { content: { boards: ArtboardBoardView[] } };
      fileBaseUrl: string | null;
    }>;
  };
  recordSnapshots: {
    mutate: (input: {
      id: string;
      snapshots: ArtboardSnapshotRecordInput[];
      versions?: Record<string, string>;
    }) => Promise<unknown>;
  };
}

export interface SnapshotTarget {
  h: number;
  source: string;
  w: number;
}

export interface ArtboardSnapshotResult {
  captured: { dynamic: boolean; path: string; reasons: string[]; source: string; w: number }[];
  failed: { error: string; source: string; w: number }[];
  /** Why nothing was captured, when nothing was. */
  skipped?: 'disabled' | 'no-browser' | 'no-file-url' | 'nothing-to-capture';
}

export interface SnapshotSelection {
  /** HTML files just written: every board that shows one, and the phone viewport if none does. */
  paths?: string[];
  /** Also every HTML board whose snapshot is missing or stale. */
  stale?: boolean;
}

/** Which pages to capture, at which viewport. */
export const selectSnapshotTargets = (
  boards: ArtboardBoardView[],
  { paths, stale }: SnapshotSelection,
): SnapshotTarget[] => {
  const targets = new Map<string, SnapshotTarget>();
  const add = (source: string, w: number, h: number) => {
    const width = Math.round(w);
    const height = Math.max(1, Math.round(h));
    const key = artboardSnapshotKey(source, width, height);
    if (!targets.has(key)) targets.set(key, { h: height, source, w: width });
  };
  const html = boards.filter(
    (board) => board.type === 'html' && board.source?.path && board.source.hash,
  );

  const wanted = new Set((paths ?? []).filter(isArtboardHtmlPath));
  for (const board of html)
    if (wanted.has(board.source!.path) || (stale && (!board.snapshot || board.snapshot.stale)))
      add(board.source!.path, board.rect.w, board.rect.h);
  const shown = new Set(html.map((board) => board.source!.path));
  for (const source of wanted)
    if (!shown.has(source)) add(source, DEFAULT_SNAPSHOT_VIEWPORT.w, DEFAULT_SNAPSHOT_VIEWPORT.h);
  return [...targets.values()];
};

export const snapshotsDisabled = () =>
  ['0', 'false', 'off', 'no'].includes(
    (process.env.LOBEHUB_ARTBOARD_SNAPSHOT ?? '').trim().toLowerCase(),
  );

const joinUrl = (base: string, filePath: string) =>
  `${base.replace(/\/$/, '')}/${filePath.split('/').map(encodeURIComponent).join('/')}`;

export interface SnapshotArtboardOptions extends SnapshotSelection {
  /** Browser to use; found on the machine when omitted. */
  browser?: () => Promise<SnapshotBrowser | undefined>;
  serverUrl: string;
}

const defaultBrowser = async () => {
  const executable = findChrome();
  return executable ? launchSnapshotBrowser(executable) : undefined;
};

/**
 * Screenshot the artboard's HTML pages in a local headless Chrome, upload them under
 * `.snapshots/` and record them. Never throws: without a browser it skips, and a page that fails
 * to render is reported and left to load as HTML.
 */
export const snapshotArtboard = async (
  api: ArtboardSnapshotApi,
  id: string,
  options: SnapshotArtboardOptions,
): Promise<ArtboardSnapshotResult> => {
  const result: ArtboardSnapshotResult = { captured: [], failed: [] };
  if (snapshotsDisabled()) return { ...result, skipped: 'disabled' };
  if (!options.stale && !options.paths?.some(isArtboardHtmlPath))
    return { ...result, skipped: 'nothing-to-capture' };

  let browser: SnapshotBrowser | undefined;
  try {
    const { artboard, fileBaseUrl } = await api.get.query({ id });
    if (!fileBaseUrl) return { ...result, skipped: 'no-file-url' };
    const targets = selectSnapshotTargets(artboard.content.boards, options);
    if (!targets.length) return { ...result, skipped: 'nothing-to-capture' };

    browser = await (options.browser ?? defaultBrowser)();
    if (!browser) return { ...result, skipped: 'no-browser' };

    // Versions as of before the pages load: a file written meanwhile then leaves its screenshot
    // stale instead of fingerprinted as fresh.
    const versions = Object.fromEntries(
      (await api.listFiles.query({ id }))
        .filter((file) => !isArtboardSnapshotPath(file.path))
        .map((file) => [file.path, file.hash]),
    );
    const base = new URL(fileBaseUrl, options.serverUrl).toString();
    const shots: { capture: PageCapture; path: string; target: SnapshotTarget }[] = [];
    for (const target of targets) {
      try {
        const capture = await browser.capture(joinUrl(base, target.source), target);
        shots.push({
          capture,
          path: artboardSnapshotPath(target.source, target.w, target.h),
          target,
        });
      } catch (error) {
        result.failed.push({
          error: (error as Error)?.message ?? String(error),
          source: target.source,
          w: target.w,
        });
      }
    }
    if (!shots.length) return result;

    await writeArtboardFiles(
      api,
      id,
      shots.map((shot) => toLocalArtboardFile(shot.path, shot.capture.bytes)),
    );
    await api.recordSnapshots.mutate({
      id,
      versions,
      snapshots: shots.map(({ capture, path: snapshotPath, target }) => ({
        dynamic: capture.dynamic,
        h: capture.h,
        path: snapshotPath,
        source: target.source,
        vh: target.h,
        w: target.w,
      })),
    });
    result.captured = shots.map(({ capture, path: snapshotPath, target }) => ({
      dynamic: capture.dynamic,
      path: snapshotPath,
      reasons: capture.reasons,
      source: target.source,
      w: target.w,
    }));
  } catch (error) {
    result.failed.push({ error: (error as Error)?.message ?? String(error), source: '*', w: 0 });
  } finally {
    await browser?.close().catch(() => {});
  }
  return result;
};

/** One line for the human output, or nothing when there is nothing worth saying. */
export const describeSnapshotResult = (result: ArtboardSnapshotResult): string[] => {
  const lines: string[] = [];
  if (result.captured.length)
    lines.push(
      `snapshots ${result.captured.length}${
        result.captured.some((shot) => shot.dynamic)
          ? ` (dynamic: ${result.captured
              .filter((shot) => shot.dynamic)
              .map((shot) => shot.source)
              .join(', ')})`
          : ''
      }`,
    );
  for (const failure of result.failed)
    lines.push(
      `snapshot failed ${failure.source}${failure.w ? ` @${failure.w}` : ''}: ${failure.error}`,
    );
  return lines;
};
