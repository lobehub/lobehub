import type { AuvForegroundUse } from '@lobechat/device-control/computer-use';

import { createLogger } from '@/utils/logger';

import { InputActivity } from './InputActivity';
import type { ReturnWatch } from './returnWatcher';

const logger = createLogger('modules:computerUse:ForegroundGate');

const QUIET_SECONDS = 2;
const MAX_WAIT_MS = 30_000;
const POLL_MS = 100;
/** Longer than a model usually takes between two steps, so a pop-up survives until the next one. */
const HOLD_MS = 20_000;
/** After this long without a command, a command without a target no longer means the last window. */
const FORGET_MS = 120_000;

/** What is in front: an app, and its window unless it has none open. */
export interface FrontWindow {
  id?: string;
  processId?: number;
}

const isSameWindow = (a: FrontWindow | undefined, b: FrontWindow | undefined) =>
  a?.id === b?.id && a?.processId === b?.processId;

/** A pop-up of an app has no id at times, so a missing one proves nothing. */
const isOtherWindow = (a: FrontWindow | undefined, b: FrontWindow | undefined) =>
  a?.processId !== b?.processId || (!!a?.id && !!b?.id && a.id !== b.id);

/** What the gate needs from the desktop. */
export interface ForegroundDesktop {
  focusWindow: (window: FrontWindow) => Promise<void>;
  /** What is in front, or `undefined` when it cannot be read. */
  readFrontWindow: () => Promise<FrontWindow | undefined>;
  readIdleSeconds: () => number;
  /**
   * Starts giving the front back on the person's first input, faster than the
   * gate itself can. The gate still does it when this fails. Returns a stop function.
   */
  watchForReturn: (watch: ReturnWatch) => () => void;
}

export type ForegroundRun<T> = { ran: false } | { ran: true; value: T };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Keeps Computer Use from taking the keyboard focus or the pointer away from
 * the person at the computer.
 *
 * A command that needs the foreground waits until the person has been quiet for
 * two seconds, and is not run at all when that does not happen within thirty.
 *
 * The person's window comes back to the front as soon as they touch the
 * keyboard or mouse, or once Computer Use has had nothing to do for a while. It
 * does not come back between two steps: menus, search results and date pickers
 * close when their window loses focus, and a capture of the screen, or typing
 * without a target, needs the window the step before brought forward.
 */
export class ForegroundGate {
  private readonly activity: InputActivity;
  /**
   * The window a command without a target means: the one of the step before, or
   * the one in front when the screen was last captured. `unknown` when that
   * cannot be told, which refuses such a command; `undefined` before the first step.
   */
  private actionWindow?: FrontWindow | 'unknown';
  /** The window Computer Use last brought forward, to know whether it still holds the front. */
  private agentWindow?: FrontWindow;
  /** Changes when the gate is closed: a command that waited since before is not run. */
  private closeCount = 0;
  private foregroundCount = 0;
  private lastUsedAt = 0;
  private monitor?: ReturnType<typeof setInterval>;
  /** The person's window, while Computer Use keeps another one in front. */
  private personWindow?: FrontWindow;
  private queue: Promise<unknown> = Promise.resolve();
  private releasing?: Promise<void>;
  private runningCount = 0;
  private runningForegroundCount = 0;
  private stopReturnWatch?: () => void;

  constructor(private readonly desktop: ForegroundDesktop) {
    this.activity = new InputActivity(desktop.readIdleSeconds);
  }

  /** Runs one AUV command, or reports that it was not run because the computer is in use. */
  async run<T>(use: AuvForegroundUse, command: () => Promise<T>): Promise<ForegroundRun<T>> {
    if (this.actionWindow && Date.now() - this.lastUsedAt >= FORGET_MS)
      this.actionWindow = 'unknown';
    this.runningCount += 1;
    try {
      return await this.dispatch(use, command);
    } finally {
      this.runningCount -= 1;
      this.lastUsedAt = Date.now();
    }
  }

  /** Drops the commands that still wait, and puts the person's window back in front. */
  async close(): Promise<void> {
    this.closeCount += 1;
    await this.release();
    // A command that came in while the front was given back is too late as well.
    this.closeCount += 1;
  }

  /** Puts the person's window back in front, if Computer Use still holds the front. */
  async release(): Promise<void> {
    clearInterval(this.monitor);
    this.releasing ??= this.giveBack().finally(() => {
      // Until here the watcher may still be giving the front back itself.
      this.stopMonitor();
      this.releasing = undefined;
    });
    return this.releasing;
  }

  private async dispatch<T>(
    use: AuvForegroundUse,
    command: () => Promise<T>,
  ): Promise<ForegroundRun<T>> {
    if (use === 'none') return { ran: true, value: await command() };
    if (use === 'view') return { ran: true, value: await this.runView(command) };

    const closeCount = this.closeCount;
    const deadline = Date.now() + MAX_WAIT_MS;
    this.foregroundCount += 1;
    this.runningForegroundCount += 1;
    const run = this.queue
      .then(() => this.runInForeground(use, command, deadline, closeCount))
      .finally(() => {
        this.runningForegroundCount -= 1;
      });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** What comes next follows from the screen as this command shows it, so remember what that was. */
  private async runView<T>(command: () => Promise<T>): Promise<T> {
    await this.releasing;
    const { foregroundCount } = this;
    const isAlone = this.runningForegroundCount === 0;
    const before = await this.desktop.readFrontWindow();
    try {
      return await command();
    } finally {
      const after = await this.desktop.readFrontWindow();
      // A command that takes the foreground meanwhile decides what comes next itself.
      if (isAlone && foregroundCount === this.foregroundCount)
        this.actionWindow = !after || isOtherWindow(before, after) ? 'unknown' : after;
    }
  }

  private async runInForeground<T>(
    use: AuvForegroundUse,
    command: () => Promise<T>,
    deadline: number,
    closeCount: number,
  ): Promise<ForegroundRun<T>> {
    let front: FrontWindow | undefined;
    do {
      if (!(await this.waitForQuiet(deadline, closeCount))) return { ran: false };
      await this.releasing;
      front = await this.desktop.readFrontWindow();
      // Reading the front window takes a moment, in which the person may be back.
    } while (!this.activity.isPersonQuietFor(QUIET_SECONDS));
    this.assertNotClosedSince(closeCount);

    this.stopMonitor();
    // Between two steps `personWindow` is already known, and `front` is the agent's.
    this.personWindow ??= front;
    let isStarted = false;
    try {
      if (use === 'current') await this.resumeActionWindow(front);
      this.assertNotClosedSince(closeCount);
      isStarted = true;
      return { ran: true, value: await command() };
    } finally {
      const actionEndedAt = this.activity.markOwnAction();
      this.agentWindow = await this.desktop.readFrontWindow();
      // A command that was refused says nothing about where the next one belongs.
      if (isStarted) this.actionWindow = this.agentWindow ?? 'unknown';
      this.holdOrForget(actionEndedAt);
    }
  }

  private assertNotClosedSince(closeCount: number) {
    if (closeCount !== this.closeCount)
      throw new Error('Not run: Computer Use was disconnected while this command was waiting.');
  }

  private async waitForQuiet(deadline: number, closeCount: number): Promise<boolean> {
    this.assertNotClosedSince(closeCount);
    while (!this.activity.isPersonQuietFor(QUIET_SECONDS)) {
      if (Date.now() >= deadline) return false;
      await sleep(POLL_MS);
      this.assertNotClosedSince(closeCount);
    }
    return true;
  }

  /**
   * If the window a command without a target means was put behind another one in
   * the meantime, bring it forward again: otherwise the text or click would land
   * in the person's window.
   */
  private async resumeActionWindow(front: FrontWindow | undefined) {
    const { actionWindow } = this;
    if (!actionWindow) return;
    if (actionWindow !== 'unknown' && !isOtherWindow(actionWindow, front)) return;
    let cause: unknown;
    if (actionWindow !== 'unknown') {
      try {
        await this.desktop.focusWindow(actionWindow);
        return;
      } catch (error) {
        cause = error;
        this.actionWindow = 'unknown';
      }
    }
    throw new Error(
      'Not run: it is not clear which window this command means. The window of the previous step is no longer available, was used too long ago, or another one came to the front since, so this command could have acted on the window the user has in front. Name the window with --target, or capture the screen again first.',
      { cause },
    );
  }

  private holdOrForget(actionEndedAt: number) {
    const agentProcessId = this.agentWindow?.processId;
    const personProcessId = this.personWindow?.processId;
    if (!this.personWindow || isSameWindow(this.agentWindow, this.personWindow)) {
      this.personWindow = undefined;
      return;
    }
    if (agentProcessId && personProcessId && agentProcessId !== personProcessId)
      this.stopReturnWatch = this.desktop.watchForReturn({
        actionEndedAt,
        agentProcessId,
        personProcessId,
      });
    this.monitor = setInterval(() => {
      const isIdle = this.runningCount === 0 && Date.now() - this.lastUsedAt >= HOLD_MS;
      if (isIdle || this.activity.hasPersonActed()) void this.release();
    }, POLL_MS);
  }

  private async giveBack() {
    const { agentWindow, personWindow } = this;
    this.personWindow = undefined;
    if (!personWindow) return;

    try {
      const front = await this.desktop.readFrontWindow();
      const isAgentInFront =
        isSameWindow(front, agentWindow) ||
        (front?.processId === agentWindow?.processId &&
          agentWindow?.processId !== personWindow.processId);
      // The person already went somewhere else themselves.
      if (!isAgentInFront) return;
      await this.desktop.focusWindow(personWindow);
    } catch (error) {
      logger.warn('Could not give the front window back:', error);
    }
  }

  private stopMonitor() {
    clearInterval(this.monitor);
    this.monitor = undefined;
    this.stopReturnWatch?.();
    this.stopReturnWatch = undefined;
  }
}
