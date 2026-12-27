/**
 * Orders input across the reliable channel (down/up/keys) and the unordered, no-retransmit pointer
 * channel (moves). Every input message carries the sender's sequence number; a move is applied only
 * when it is newer than everything applied so far, so a late move can neither jump backwards nor
 * land after the `up` that ended its gesture.
 */
export class PointerOrder {
  private last = -Infinity;

  /** Records an event from the reliable channel, which is always applied. */
  applied(sequence: number) {
    this.last = Math.max(this.last, sequence);
  }

  acceptMove(sequence: number): boolean {
    if (sequence <= this.last) return false;
    this.last = sequence;
    return true;
  }
}
