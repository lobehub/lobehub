import type { StreamPairingState } from '@lobechat/electron-client-ipc';

import {
  askDesktopConsent,
  CONSENT_TIMEOUT_MS,
  type ConsentChoice,
  type ConsentPrompt,
} from '../consent/desktopConsent';
import { INVITE_TTL_MS, type PairInvites } from './pairInvites';
import type { PairChange } from './pairSessions';

/** What the invited device's panel shows: whom it pairs with, and the digits to check there. */
export interface InvitedPanel {
  code: string;
  host: string;
}

export interface StreamPairingDeps {
  /** The consent panel, for a pairing nobody here invited. */
  askPanel: (prompt: ConsentPrompt, ended?: AbortSignal) => Promise<ConsentChoice>;
  /** To this app's windows. */
  broadcast: (state: StreamPairingState) => void;
  cancelPair: (sessionId: string) => void;
  invites: PairInvites;
  /** Tells the person at an invited device how its pairing ended. */
  notify: (outcome: 'failed' | 'paired', host: string, reason?: string) => void;
  /** The invited device's panel; `deny` cancels the pairing. Aborting closes it. */
  showInvitedPanel: (
    panel: InvitedPanel,
    signal: AbortSignal,
  ) => Promise<ConsentChoice | undefined>;
  startPair: (deviceId: string, options?: { sessionId?: string }) => { sessionId: string };
}

const MAX_NAME = 200;

/**
 * Pairing in this app, both ways (see pairSessions and pairInvites):
 *
 * - This device pairs with another (`pairWith`), or answers another's invite (`onInvite`): a
 *   viewer session that only pairs. Invited, it shows the digits in the consent panel with a cancel,
 *   and a notification when it is over.
 * - This computer invites another device (`invite`): the pairing that answers is asked in this
 *   app's window, where the person who invited is, instead of the consent panel.
 *
 * Every step goes to the app's windows as a `StreamPairingState`.
 */
export class StreamPairing {
  private nextRequestId = 0;
  /** Host side: invites not answered yet, by session id, with their give-up timers. */
  private readonly waiting = new Map<string, { deviceId: string; timer: NodeJS.Timeout }>();
  /** Host side: pairings asked in this window, by viewer device. */
  private readonly asked = new Map<string, { requestId: number; sessionId: string }>();
  private readonly answers = new Map<number, (choice: ConsentChoice | undefined) => void>();
  /** Invited side: pairing sessions this device opened for an invite, by session id. */
  private readonly invited = new Map<string, { host: string; panel?: AbortController }>();

  constructor(private readonly deps: StreamPairingDeps) {}

  pairWith(deviceId: string) {
    return this.deps.startPair(deviceId);
  }

  invite(deviceId: string) {
    const { sessionId } = this.deps.invites.invite(deviceId);
    const timer = setTimeout(() => {
      if (!this.waiting.delete(sessionId)) return;
      this.deps.invites.withdraw(sessionId);
      this.hostState(deviceId, sessionId, { reason: 'no_answer', stage: 'failed' });
    }, INVITE_TTL_MS);
    this.waiting.set(sessionId, { deviceId, timer });
    this.hostState(deviceId, sessionId, { stage: 'waiting' });
    return { sessionId };
  }

  /** The person here answered the pairing shown in this window. */
  answer(requestId: number, choice: ConsentChoice) {
    this.answers.get(requestId)?.(choice);
  }

  /** Stops a pairing this device takes part in, whichever way it goes. */
  cancel(sessionId: string) {
    const waiting = this.waiting.get(sessionId);
    if (waiting) {
      clearTimeout(waiting.timer);
      this.waiting.delete(sessionId);
      this.deps.invites.withdraw(sessionId);
      this.hostState(waiting.deviceId, sessionId, { reason: 'cancelled', stage: 'failed' });
      return;
    }
    for (const asked of this.asked.values()) {
      if (asked.sessionId === sessionId) this.answers.get(asked.requestId)?.('deny');
    }
    this.deps.cancelPair(sessionId);
  }

  /**
   * Asks about a pairing from `viewerDeviceId`: in this window when it answers an invite from here,
   * else in the consent panel.
   */
  async ask(viewerDeviceId: string, prompt: ConsentPrompt, ended?: AbortSignal) {
    const sessionId = this.deps.invites.take(viewerDeviceId);
    const waiting = sessionId ? this.waiting.get(sessionId) : undefined;
    if (!sessionId || !waiting) return this.deps.askPanel(prompt, ended);
    clearTimeout(waiting.timer);
    this.waiting.delete(sessionId);
    const requestId = ++this.nextRequestId;
    this.asked.set(viewerDeviceId, { requestId, sessionId });
    this.hostState(viewerDeviceId, sessionId, {
      ...(prompt.code && { code: prompt.code }),
      requestId,
      stage: 'confirm',
    });
    const choice = await askDesktopConsent(
      (signal) =>
        new Promise<ConsentChoice | undefined>((resolve) => {
          this.answers.set(requestId, resolve);
          signal.addEventListener('abort', () => resolve(undefined), { once: true });
        }),
      CONSENT_TIMEOUT_MS,
      ended,
    );
    this.answers.delete(requestId);
    if (choice === 'deny') this.settled(viewerDeviceId, false);
    return choice;
  }

  /** Host side: the pairing from `viewerDeviceId` was decided. */
  settled(viewerDeviceId: string, granted: boolean) {
    const asked = this.asked.get(viewerDeviceId);
    if (!asked) {
      // Asked in the consent panel: the windows still refresh who is paired.
      if (granted) this.hostState(viewerDeviceId, '', { stage: 'paired' });
      return;
    }
    this.asked.delete(viewerDeviceId);
    this.hostState(
      viewerDeviceId,
      asked.sessionId,
      granted ? { stage: 'paired' } : { reason: 'denied', stage: 'failed' },
    );
  }

  /** Another device invites this one to pair with it. */
  onInvite(fromDeviceId: string, sessionId: string, payload: unknown) {
    if (!this.deps.invites.accept(fromDeviceId, payload)) return;
    const name = (payload as { name?: unknown }).name;
    const host =
      typeof name === 'string' && name.trim() && name.length <= MAX_NAME
        ? name.trim()
        : fromDeviceId;
    this.invited.set(sessionId, { host });
    try {
      this.deps.startPair(fromDeviceId, { sessionId });
    } catch {
      this.invited.delete(sessionId);
    }
  }

  /** A pairing session of this device moved on. */
  onPairChange(change: PairChange) {
    const { stage } = change.stage;
    this.deps.broadcast({
      ...('code' in change.stage && { code: change.stage.code }),
      deviceId: change.deviceId,
      ...('reason' in change.stage && { reason: change.stage.reason }),
      role: 'viewer',
      sessionId: change.sessionId,
      stage,
    });
    const invited = this.invited.get(change.sessionId);
    if (!invited) return;
    if (change.stage.stage === 'code' && !invited.panel) {
      const panel = (invited.panel = new AbortController());
      void this.deps
        .showInvitedPanel({ code: change.stage.code, host: invited.host }, panel.signal)
        .then((choice) => {
          if (choice === 'deny' && !panel.signal.aborted) this.deps.cancelPair(change.sessionId);
        });
      return;
    }
    if (change.stage.stage === 'paired' || change.stage.stage === 'failed') {
      this.invited.delete(change.sessionId);
      invited.panel?.abort();
      const reason = change.stage.stage === 'failed' ? change.stage.reason : undefined;
      if (reason !== 'cancelled')
        this.deps.notify(
          change.stage.stage === 'paired' ? 'paired' : 'failed',
          invited.host,
          reason,
        );
    }
  }

  private hostState(
    deviceId: string,
    sessionId: string,
    state: Pick<StreamPairingState, 'code' | 'reason' | 'requestId' | 'stage'>,
  ) {
    this.deps.broadcast({ deviceId, role: 'host', sessionId, ...state });
  }
}
