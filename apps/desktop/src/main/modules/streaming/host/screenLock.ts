import type { ControlMessage } from '@lobechat/electron-client-ipc/streaming';

const RETURN_KEY = 36;
const WAKE_POLL_MS = 100;
const WAKE_TIMEOUT_MS = 5000;
const POLL_MS = 1000;
// The password field appears a moment after the Mac is woken; keys typed before it are lost.
const SETTLE_MS = 1000;
const KEY_GAP_MS = 30;
const RESULT_TIMEOUT_MS = 6000;
const RESULT_POLL_MS = 250;

export interface ScreenLockSystem {
  declareUserActivity: () => void;
  isDisplayAsleep: () => boolean;
  isLocked: () => boolean;
  lock: () => void;
  tapKey: (keyCode: number) => void;
  typeText: (text: string) => void;
}

type LockMessage = Extract<ControlMessage, { type: 'screen-lock' } | { type: 'unlock-result' }>;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class ScreenLockGuard {
  private timer?: ReturnType<typeof setInterval>;
  private locked?: boolean;
  private unlocking = false;
  // Only a Mac this session unlocked is locked again when it ends; one its owner unlocked is theirs.
  private unlockedHere = false;

  constructor(
    private readonly system: ScreenLockSystem,
    private readonly send: (message: LockMessage) => void,
  ) {}

  // Display sleep is independent of the session lock. ScreenCaptureKit may list no
  // displays during wake, before watch() can even start.
  async wakeForCapture(signal: AbortSignal) {
    signal.throwIfAborted();
    if (!this.system.isDisplayAsleep()) return;
    this.system.declareUserActivity();
    // Let capture make the final decision if the display state never changes.
    for (let waited = 0; waited < WAKE_TIMEOUT_MS; waited += WAKE_POLL_MS) {
      await sleep(WAKE_POLL_MS);
      signal.throwIfAborted();
      if (!this.system.isDisplayAsleep()) return;
    }
  }

  watch() {
    if (this.timer) return;
    this.check();
    this.timer = setInterval(() => this.check(), POLL_MS);
  }

  async unlock(password: string) {
    if (this.unlocking) return;
    if (!this.system.isLocked()) {
      this.check();
      this.send({ outcome: 'unlocked', type: 'unlock-result' });
      return;
    }
    this.unlocking = true;
    try {
      this.system.declareUserActivity();
      await sleep(SETTLE_MS);
      for (const character of password) {
        this.system.typeText(character);
        await sleep(KEY_GAP_MS);
      }
      this.system.tapKey(RETURN_KEY);
      const unlocked = await this.waitUntilUnlocked();
      if (unlocked) this.unlockedHere = true;
      this.check();
      this.send({ outcome: unlocked ? 'unlocked' : 'still_locked', type: 'unlock-result' });
    } finally {
      this.unlocking = false;
    }
  }

  close() {
    clearInterval(this.timer);
    this.timer = undefined;
    if (this.unlockedHere && !this.system.isLocked()) this.system.lock();
    this.unlockedHere = false;
  }

  private async waitUntilUnlocked() {
    for (let waited = 0; waited < RESULT_TIMEOUT_MS; waited += RESULT_POLL_MS) {
      if (!this.system.isLocked()) return true;
      await sleep(RESULT_POLL_MS);
    }
    return !this.system.isLocked();
  }

  private check() {
    const locked = this.system.isLocked();
    if (locked === this.locked) return;
    this.locked = locked;
    if (locked) {
      this.unlockedHere = false;
      this.system.declareUserActivity();
    }
    this.send({ locked, type: 'screen-lock' });
  }
}
