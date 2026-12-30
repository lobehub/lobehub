/** How long the person at the PC has to answer; no answer counts as a no. */
export const PROMPT_ANSWER_MS = 60_000;
/** After a no, the same viewer is turned down without asking again for this long. */
export const PROMPT_COOLDOWN_MS = 5 * 60_000;
/** After remote control was turned on, opens still reaching this app wait this long for the service. */
export const PROMPT_STARTING_MS = 90_000;

/** What turning remote control on answered (see createRemoteControlSetup). */
type EnableResult = { ok: true } | { ok: false; reason: string };

export interface RemoteControlPromptDeps {
  answerMs?: number;
  /** Lets this viewer's next session in without the consent dialog: the person just allowed it. */
  approve: (viewerDeviceId: string) => void;
  /** Asks the person at the PC whether to turn remote control on; aborted when the time is up. */
  ask: (viewerName: string | undefined, signal: AbortSignal) => Promise<boolean>;
  /** Turns remote control on: one UAC prompt to install the service, or none to start it again. */
  enable: () => Promise<EnableResult>;
  log?: (message: string) => void;
  now?: () => number;
  /** The viewer's name when this PC knows it (an always-allowed device). */
  viewerName: (viewerDeviceId: string) => string | undefined;
}

/** The refusals a question to the person at the PC can turn into a yes. */
const ASKABLE = new Set(['remote_control_off', 'remote_control_other_account']);

/**
 * A viewer opened this PC while remote control is not on for this account: instead of turning it
 * down for good, ask the person at the PC whether to turn it on. Viewers are told
 * `remote_control_asking` meanwhile, and keep opening until the service's publisher answers them
 * or this says no (`remote_control_declined`, `remote_control_failed`). One question at a time.
 */
export class RemoteControlPrompt {
  private busy?: Promise<void>;
  private startingUntil = 0;
  private readonly outcomes = new Map<string, { reason: string; until: number }>();

  constructor(private readonly deps: RemoteControlPromptDeps) {}

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  /** The code to turn this open down with, given what remote control lacks (see publishRefusal). */
  refuse(viewerDeviceId: string, base: string): string {
    const now = this.now();
    const pending = !!this.busy || now < this.startingUntil;
    if (pending && (ASKABLE.has(base) || base === 'remote_control_unreachable'))
      return 'remote_control_asking';
    if (!ASKABLE.has(base)) return base;
    const outcome = this.outcomes.get(viewerDeviceId);
    if (outcome && now < outcome.until) return outcome.reason;
    this.outcomes.delete(viewerDeviceId);
    this.busy = this.run(viewerDeviceId).finally(() => {
      this.busy = undefined;
    });
    return 'remote_control_asking';
  }

  /** Resolves once the question (and turning remote control on) is over. */
  async settled() {
    await this.busy;
  }

  private remember(viewerDeviceId: string, reason: string) {
    this.outcomes.set(viewerDeviceId, { reason, until: this.now() + PROMPT_COOLDOWN_MS });
    this.deps.log?.(`remote control for ${viewerDeviceId} not turned on: ${reason}`);
  }

  private async run(viewerDeviceId: string) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.deps.answerMs ?? PROMPT_ANSWER_MS);
    let yes = false;
    try {
      yes = await this.deps.ask(this.deps.viewerName(viewerDeviceId), controller.signal);
    } catch {
      yes = false;
    } finally {
      clearTimeout(timer);
    }
    if (!yes || controller.signal.aborted)
      return this.remember(viewerDeviceId, 'remote_control_declined');
    this.deps.log?.(`turning remote control on for ${viewerDeviceId}`);
    const result: EnableResult = await this.deps
      .enable()
      .catch(() => ({ ok: false, reason: 'failed' }));
    // apps/desktop is not strict: `ok` does not narrow the union, `in` does.
    if ('reason' in result) {
      // `denied`: Windows' own prompt was answered No.
      return this.remember(
        viewerDeviceId,
        result.reason === 'denied' ? 'remote_control_declined' : 'remote_control_failed',
      );
    }
    this.deps.approve(viewerDeviceId);
    this.startingUntil = this.now() + PROMPT_STARTING_MS;
  }
}
