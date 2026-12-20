import type { DeviceClient, DeviceScope } from '@lobechat/types';
import debug from 'debug';

import { deviceService } from '@/services/device';

import { type TerminalSessionSink, xtermManager } from './xtermManager';

const log = debug('lobe-desktop:chat-terminal');

/**
 * How long an idle terminal waits before asking its device for new output.
 *
 * The device RPC surface is request/response, so output arrives by polling
 * rather than pushed over a socket. 300ms is a deliberate middle: fast enough
 * that typing feels live (a `sudo` password prompt is indistinguishable from a
 * local one), slow enough that an idle panel is not a request flood.
 * Full-screen interactive programs are out of scope for this transport.
 */
export const TERMINAL_POLL_INTERVAL_MS = 300;

/**
 * Longest a failed read waits before the next attempt.
 *
 * A device that dropped off the network comes back on its own, so a read that
 * failed for a transport reason is retried rather than ending the session — but
 * a disconnected panel must not keep asking at poll speed. Consecutive failures
 * double the delay up to this ceiling.
 */
export const TERMINAL_RETRY_MAX_MS = 5000;

/**
 * How often a terminal nobody is looking at (its page hidden) reads.
 *
 * Not a pause: the device's idle sweep counts reads as activity, so a shell
 * left unread in a background tab would be reaped. One read every 30s keeps
 * it alive while cutting the traffic of a forgotten tab about a hundredfold;
 * output in between waits in the device's buffer.
 */
export const TERMINAL_BACKGROUND_POLL_MS = 30_000;

/** Device RPC payloads carry bytes as base64; PTY output is not always valid UTF-8. */
const encodeBase64 = (text: string): string => {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const decodeBase64 = (base64: string): string => {
  const binary = atob(base64);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
};

type UnloadCloser = (input: {
  client?: DeviceClient;
  engine?: 'go-v1';
  deviceId: string;
  id: string;
}) => Promise<unknown>;

interface DeviceTerminalInfo {
  /** The device client hosting the shell; every later call is kept on it. */
  client?: DeviceClient;
  cwd: string;
  id: string;
  pid: number;
  shell: string;
}

/**
 * One interactive shell on a remote device, driven over the device RPC surface.
 *
 * The PTY itself lives on the device, in its `lh connect` process or desktop
 * app; this object owns only the polling cursor and the sink that routes
 * keystrokes back. Because the
 * shell is a real PTY, `sudo` sees a controlling terminal and prompts for its
 * password exactly as it would locally — the password never leaves the device
 * and nothing about it is stored anywhere.
 */
export class DeviceTerminalSession {
  private cursor = 0;
  private disposed = false;
  private exited = false;
  /** Consecutive failed reads, which is what widens the retry delay. */
  private failures = 0;
  private retryListeners = new Set<(retrying: boolean) => void>();
  private timer?: ReturnType<typeof setTimeout>;
  /** Set while nobody can see the terminal: reads slow down. */
  private background = false;
  private detached = false;

  private updateVisibility = () => {
    this.setBackground(this.detached || document.visibilityState === 'hidden');
  };

  private onPageHide = (event: PageTransitionEvent) => {
    // A cached page still owns its shell. A real navigation releases it.
    if (!event.persisted) this.disposeOnUnload();
  };
  /** A read is in flight; a second one must not start alongside it. */
  private polling = false;

  /**
   * Keystrokes waiting to be sent.
   *
   * Each `writeTerminal` is a separate request, and two of them in flight can
   * arrive out of order — which scrambles fast input (a paste, or a test
   * typing at machine speed) even though it looks fine at typing speed. So
   * input is appended here and flushed strictly one request at a time, which
   * also coalesces a burst of keystrokes into a single call.
   */
  private pendingInput = '';
  private sendingInput = false;
  private changing?: Promise<void>;

  /** The gateway accepts one PTY mutation at a time. Keep a read independent,
   * but sequence resize, script input, typed input and the normal close.
   * An ambiguous write is never submitted again. */
  private async change(run: () => Promise<unknown>) {
    const apply = async () => {
      if (this.disposed) throw new Error('Terminal session ended');
      await run();
    };
    if (!this.engine) return apply();
    const current = this.changing ? this.changing.then(apply) : apply();
    const settled = current.catch(() => {});
    this.changing = settled;
    try {
      await current;
    } finally {
      if (this.changing === settled) this.changing = undefined;
    }
  }

  private constructor(
    readonly deviceId: string,
    readonly info: DeviceTerminalInfo,
    /** Pins every call to the device's scope; absent follows the active workspace. */
    private readonly scope?: DeviceScope,
    /** Ends the shell from `pagehide` (see {@link disposeOnUnload}); absent if it failed to prepare. */
    private readonly closeOnUnload?: UnloadCloser,
    /** Session ownership never moves to a different gateway on topic changes. */
    private readonly engine?: 'go-v1',
  ) {}

  /**
   * Open a shell on `deviceId` and start draining it. Throws when the device
   * refuses (offline, or a client without PTY support) so the panel can show
   * why instead of waiting on a session that will never appear.
   */
  static async open(
    deviceId: string,
    params: { cols: number; cwd?: string; rows: number },
    options: { engine?: 'go-v1'; scope?: DeviceScope } = {},
  ): Promise<DeviceTerminalSession> {
    // The unload closer is prepared alongside the shell and the session is only
    // handed out once both are ready, so a page closed right after the shell
    // opens still ends it. A closer that fails to prepare is not fatal:
    // `disposeOnUnload` then falls back to an ordinary close.
    const [info, closeOnUnload] = await Promise.all([
      deviceService.createTerminalSession(
        { ...params, deviceId, ...(options.engine && { engine: options.engine }) },
        options.scope,
      ) as Promise<DeviceTerminalInfo>,
      deviceService.prepareCloseTerminalOnUnload(options.scope).catch((error): undefined => {
        log('preparing the unload close failed: %O', error);
        return undefined;
      }),
    ]);
    const session = new DeviceTerminalSession(
      deviceId,
      info,
      options.scope,
      closeOnUnload,
      options.engine,
    );
    // Registered before the first poll so input typed during the initial read
    // is not dropped.
    xtermManager.setSessionSink(info.id, session.sink);
    if (options.engine && typeof window !== 'undefined') {
      window.addEventListener('pagehide', session.onPageHide);
      document.addEventListener('visibilitychange', session.updateVisibility);
      session.updateVisibility();
    }
    void session.poll();
    return session;
  }

  get sessionId() {
    return this.info.id;
  }

  /** Whether the last read failed and the session is retrying on a backoff. */
  get retrying() {
    return this.failures > 0;
  }

  /** Follow {@link retrying} as reads start failing and recover. */
  onRetryingChange(listener: (retrying: boolean) => void) {
    this.retryListeners.add(listener);
    return () => {
      this.retryListeners.delete(listener);
    };
  }

  /**
   * Where this session's calls go. A device can hold both `lh connect` and the
   * desktop app, each with its own sessions, so the calls name the client that
   * created this shell instead of letting the gateway pick one per call.
   */
  private get target() {
    return {
      client: this.info.client,
      deviceId: this.deviceId,
      ...(this.engine && { engine: this.engine }),
    };
  }

  /** How this session's keystrokes and resizes reach the device. */
  readonly sink: TerminalSessionSink = {
    setAttached: (attached) => {
      if (!this.engine || this.disposed) return;
      this.detached = !attached;
      this.updateVisibility();
    },
    close: () => {
      void this.dispose();
    },
    resize: (sessionId, cols, rows) => {
      void this.change(() =>
        deviceService.resizeTerminal({ ...this.target, cols, id: sessionId, rows }, this.scope),
      ).catch((error) => log('resizeTerminal %s failed: %O', sessionId, error));
    },
    write: (sessionId, data) => {
      this.queueInput(sessionId, data);
    },
  };

  // Initial script submission needs an acknowledgement, unlike individual keystrokes.
  async writeInput(data: string) {
    await this.change(() =>
      deviceService.writeTerminal(
        { ...this.target, data: encodeBase64(data), id: this.info.id },
        this.scope,
      ),
    );
  }

  private queueInput(sessionId: string, data: string) {
    if (this.disposed) return;
    this.pendingInput += data;
    if (this.sendingInput) return;
    this.sendingInput = true;
    void this.flushInput(sessionId);
  }

  private async flushInput(sessionId: string) {
    try {
      while (this.pendingInput) {
        const batch = this.pendingInput;
        this.pendingInput = '';
        await this.writeInput(batch);
      }
    } catch (error) {
      // The batch is dropped rather than retried: a persistent failure here
      // would otherwise spin. Output keeps flowing, so the terminal stays
      // usable and the failure is visible in the log.
      log('writeTerminal %s failed: %O', sessionId, error);
    } finally {
      this.sendingInput = false;
    }
  }

  /** Stop polling and end the shell on the device. Safe to call twice. */
  async dispose(): Promise<void> {
    if (!this.stop()) return;
    try {
      if (this.changing) await this.changing;
      await deviceService.closeTerminal(
        { ...this.target, id: this.info.id },
        { scope: this.scope },
      );
    } catch (error) {
      log('closeTerminal %s failed: %O', this.info.id, error);
    }
  }

  /**
   * End the shell while the page itself is going away (`pagehide`). The close
   * goes out as a keepalive request, which the browser still delivers after the
   * tab closes; an ordinary one is cancelled with the page, and the shell would
   * live on until the device's idle sweep. Must be called synchronously from the
   * event: the request has to start before the page is torn down. Safe to call
   * after `dispose`.
   */
  disposeOnUnload(): void {
    if (!this.stop()) return;
    const input = { ...this.target, id: this.info.id };
    // Without a prepared closer the ordinary close is the best left: it may
    // still go out before the page is gone.
    const request = this.closeOnUnload
      ? this.closeOnUnload(input)
      : deviceService.closeTerminal(input, { scope: this.scope });
    void request.catch((error) =>
      log('closeTerminal %s on unload failed: %O', this.info.id, error),
    );
  }

  /**
   * Slow reads down while the terminal cannot be seen, and catch up at once
   * when it can again.
   */
  setBackground(background: boolean) {
    if (this.background === background) return;
    this.background = background;
    if (background || this.polling || this.disposed || this.exited) return;
    // Back in view: read now instead of waiting out the slow interval.
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    void this.poll();
  }

  /** Stop polling; `false` when the session was already stopped. */
  private stop(): boolean {
    if (this.disposed) return false;
    this.disposed = true;
    this.pendingInput = '';
    if (this.engine && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', this.onPageHide);
      document.removeEventListener('visibilitychange', this.updateVisibility);
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    return true;
  }

  private async poll(): Promise<void> {
    if (this.disposed || this.exited || this.polling) return;
    this.polling = true;
    this.timer = undefined;
    const wasRetrying = this.retrying;

    try {
      // Drain until the device has nothing left rather than returning one chunk
      // per interval, so a burst (a build log) is not paced by the poll.
      for (;;) {
        const result = await deviceService.readTerminal(
          { ...this.target, cursor: this.cursor, id: this.info.id },
          this.scope,
        );

        if (this.disposed) return;
        this.cursor = result.nextCursor;
        if (result.chunk) {
          xtermManager.write(this.info.id, decodeBase64(result.chunk));
        }

        if (result.exited) {
          this.exited = true;
          this.stop();
          // The session is gone device-side; the exit code only tells the store
          // to close the pane.
          xtermManager.notifyExit(this.info.id, result.exitCode ?? 0);
          return;
        }

        if (!result.chunk) break;
      }
      this.failures = 0;
    } catch (error) {
      // A single failed read is usually a dropped request, not a dead shell, so
      // keep polling — but on a widening delay: a device that is off the network
      // cannot be read from, and asking every 300ms would turn a disconnected
      // panel into a request flood. A device that outlived its session does not
      // land here at all: it answers such a read with `exited`.
      this.failures += 1;
      log('readTerminal %s failed (%d in a row): %O', this.info.id, this.failures, error);
    }

    if (this.retrying !== wasRetrying) {
      for (const listener of this.retryListeners) listener(this.retrying);
    }

    this.polling = false;
    if (this.disposed || this.exited) return;
    this.timer = setTimeout(() => void this.poll(), this.nextDelay());
  }

  private nextDelay(): number {
    if (this.background) return TERMINAL_BACKGROUND_POLL_MS;
    if (!this.failures) return TERMINAL_POLL_INTERVAL_MS;
    return Math.min(TERMINAL_POLL_INTERVAL_MS * 2 ** this.failures, TERMINAL_RETRY_MAX_MS);
  }
}
