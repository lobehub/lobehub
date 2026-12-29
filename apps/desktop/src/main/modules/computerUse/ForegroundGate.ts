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
  /** The window Computer Use last worked in. */
  private agentWindow?: FrontWindow;
  private lastUsedAt = 0;
  private monitor?: ReturnType<typeof setInterval>;
  /** The person's window, while Computer Use keeps another one in front. */
  private personWindow?: FrontWindow;
  private queue: Promise<unknown> = Promise.resolve();
  private releasing?: Promise<void>;
  private runningCount = 0;
  private stopReturnWatch?: () => void;

  constructor(private readonly desktop: ForegroundDesktop) {
    this.activity = new InputActivity(desktop.readIdleSeconds);
  }

  /** Runs one AUV command, or reports that it was not run because the computer is in use. */
  async run<T>(use: AuvForegroundUse, command: () => Promise<T>): Promise<ForegroundRun<T>> {
    if (Date.now() - this.lastUsedAt >= FORGET_MS) this.agentWindow = undefined;
    this.runningCount += 1;
    try {
      return await this.dispatch(use, command);
    } finally {
      this.runningCount -= 1;
      this.lastUsedAt = Date.now();
    }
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
    if (use === 'none' || use === 'view') {
      // What comes next follows from the screen as this command shows it.
      if (use === 'view' && !this.personWindow) this.agentWindow = undefined;
      return { ran: true, value: await command() };
    }

    const deadline = Date.now() + MAX_WAIT_MS;
    const run = this.queue.then(() => this.runInForeground(use, command, deadline));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async runInForeground<T>(
    use: AuvForegroundUse,
    command: () => Promise<T>,
    deadline: number,
  ): Promise<ForegroundRun<T>> {
    let front: FrontWindow | undefined;
    do {
      if (!(await this.waitForQuiet(deadline))) return { ran: false };
      await this.releasing;
      front = await this.desktop.readFrontWindow();
      // Reading the front window takes a moment, in which the person may be back.
    } while (!this.activity.isPersonQuietFor(QUIET_SECONDS));

    this.stopMonitor();
    // Between two steps `personWindow` is already known, and `front` is the agent's.
    this.personWindow ??= front;
    try {
      if (use === 'current') await this.resumeAgentWindow(front);
      return { ran: true, value: await command() };
    } finally {
      const actionEndedAt = this.activity.markOwnAction();
      this.agentWindow = await this.desktop.readFrontWindow();
      this.holdOrForget(actionEndedAt);
    }
  }

  private async waitForQuiet(deadline: number): Promise<boolean> {
    while (!this.activity.isPersonQuietFor(QUIET_SECONDS)) {
      if (Date.now() >= deadline) return false;
      await sleep(POLL_MS);
    }
    return true;
  }

  /**
   * A command without a target means the window of the step before. If that
   * window was put behind the person's in the meantime, bring it forward again:
   * otherwise the text or click would land in the person's window.
   */
  private async resumeAgentWindow(front: FrontWindow | undefined) {
    const agentWindow = this.agentWindow;
    if (!agentWindow || isSameWindow(agentWindow, front)) return;
    try {
      await this.desktop.focusWindow(agentWindow);
    } catch (error) {
      this.agentWindow = undefined;
      throw new Error(
        'Not run: the window of the previous step is no longer available, so this command would have acted on the window the user has in front. Name the window with --target, or activate the application first.',
        { cause: error },
      );
    }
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
