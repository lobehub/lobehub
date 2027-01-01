/** Timer jitter to forgive when two readings of the same event are compared. */
const TOLERANCE_MS = 200;

/**
 * Tells a person's keyboard and mouse input from Computer Use's own.
 *
 * The system reports only how long ago the last input was, and AUV's clicks and
 * keys count as input too. So input counts as a person's when it came after the
 * last AUV action ended.
 *
 * Electron rounds that time down to whole seconds: one reading places the last
 * input within a second. Repeated readings narrow it down, because the count
 * steps up exactly a second after the input.
 */
export class InputActivity {
  /** The latest the last input can have been. */
  private lastInputAt = Number.NEGATIVE_INFINITY;
  private ownActionEndedAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly readIdleSeconds: () => number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Call right after an AUV action: input up to now, which it returns, was its own. */
  markOwnAction(): number {
    this.ownActionEndedAt = this.now();
    this.lastInputAt = this.ownActionEndedAt;
    return this.ownActionEndedAt;
  }

  /** Whether a person touched the keyboard or mouse since the last AUV action. */
  hasPersonActed(): boolean {
    this.sample();
    return this.lastInputAt > this.ownActionEndedAt + TOLERANCE_MS;
  }

  /**
   * Whether no person has touched the keyboard or mouse for `seconds`. Within
   * about a second of an AUV action the readings cannot tell yet, and this says
   * no: waiting that moment beats taking the focus from someone who just returned.
   */
  isPersonQuietFor(seconds: number): boolean {
    if (this.sample() >= seconds) return true;
    const canTell = this.now() > this.ownActionEndedAt + 1000 + TOLERANCE_MS;
    return canTell && this.lastInputAt <= this.ownActionEndedAt + TOLERANCE_MS;
  }

  private sample(): number {
    const idleSeconds = this.readIdleSeconds();
    const latest = this.now() - idleSeconds * 1000;
    const isNewInput = latest - 1000 > this.lastInputAt + TOLERANCE_MS;
    this.lastInputAt = isNewInput ? latest : Math.min(this.lastInputAt, latest);
    return idleSeconds;
  }
}
