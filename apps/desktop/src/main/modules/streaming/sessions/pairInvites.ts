/** How long an invite to pair may wait for the invited device to open its pairing session. */
export const INVITE_TTL_MS = 60_000;

/** The invited side answers one device's invites at most this often: a flood opens nothing new. */
export const INVITE_COOLDOWN_MS = 5000;

export interface InviteSignal {
  kind: 'invite';
  /** `name`: what the invited device calls this one until it compared the digits; display only. */
  payload: { name: string; purpose: 'pair' };
  sessionId: string;
  targetDeviceId: string;
}

/**
 * Invites to pair, both ways. Inviting: the person at this computer, about to leave it unattended,
 * asks another device of theirs to open a pairing session to it; the pairing that answers (same
 * device, same session id, within a minute) is asked in this app's window instead of the consent
 * panel, where that person already is. Invited: this device opens that pairing session. An invite
 * grants nothing: the digits are still compared, and only the computer being paired with trusts.
 */
export class PairInvites {
  private readonly sent = new Map<string, { deviceId: string; until: number }>();
  private readonly answered = new Map<string, number>();

  constructor(
    private readonly deps: {
      newId: () => string;
      now?: () => number;
      ownName: () => string;
      send: (signal: InviteSignal) => void;
    },
  ) {}

  invite(deviceId: string): { sessionId: string } {
    const sessionId = this.deps.newId();
    this.sent.set(sessionId, { deviceId, until: this.now() + INVITE_TTL_MS });
    this.deps.send({
      kind: 'invite',
      payload: { name: this.deps.ownName(), purpose: 'pair' },
      sessionId,
      targetDeviceId: deviceId,
    });
    return { sessionId };
  }

  /**
   * The invite a pairing from `deviceId` answers (its session id), used up; else undefined. By device
   * only: a helper's consent request does not say which session it is for.
   */
  take(deviceId: string): string | undefined {
    const now = this.now();
    for (const [sessionId, invite] of this.sent) {
      if (invite.deviceId !== deviceId || invite.until < now) continue;
      this.sent.delete(sessionId);
      return sessionId;
    }
    return undefined;
  }

  pending(sessionId: string) {
    const invite = this.sent.get(sessionId);
    return !!invite && invite.until >= this.now();
  }

  withdraw(sessionId: string) {
    this.sent.delete(sessionId);
  }

  /** Whether to answer an invite from `fromDeviceId` carrying `payload`. */
  accept(fromDeviceId: string, payload: unknown): boolean {
    if (typeof payload !== 'object' || payload === null) return false;
    if ((payload as { purpose?: unknown }).purpose !== 'pair') return false;
    const last = this.answered.get(fromDeviceId);
    const now = this.now();
    if (last !== undefined && now - last < INVITE_COOLDOWN_MS) return false;
    this.answered.set(fromDeviceId, now);
    return true;
  }

  private now() {
    return (this.deps.now ?? Date.now)();
  }
}
