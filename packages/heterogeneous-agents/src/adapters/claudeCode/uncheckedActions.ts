/** Why auto mode had no verdict; `nobody_to_ask` is a person's approval instead, and never flags the run. */
const AUTO_MODE_UNCHECKED = new Set(['no_check_in_session', 'no_verdict']);

/**
 * Whether a `result` is a finished reply that Claude Code flags `is_error` only
 * because auto mode could not run its safety check on some tool calls.
 *
 * Those calls did not run, Claude was told so, and the turn went on to a normal
 * end: `subtype: 'success'`, `terminal_reason: 'completed'`, the reply in
 * `result`. Print mode then exits 1 (2.1.355). Common behind a gateway that
 * does not pass the check through. The reply already says what was blocked, so
 * showing it a second time as an error card tells the user nothing.
 */
export const isUncheckedActionsResult = (raw: any): boolean =>
  !!raw?.is_error &&
  raw.subtype === 'success' &&
  raw.api_error_status == null &&
  (raw.terminal_reason == null || raw.terminal_reason === 'completed') &&
  typeof raw.result === 'string' &&
  raw.result.trim() !== '' &&
  Array.isArray(raw.permission_denials) &&
  raw.permission_denials.some((denial: any) =>
    AUTO_MODE_UNCHECKED.has(denial?.auto_mode_unchecked),
  );

/**
 * Whether the session's last word was such a reply. A later turn clears it, so
 * a crash in the middle of that turn still counts as a failure.
 */
export class UncheckedActionsEnd {
  private ended = false;

  get isEnd(): boolean {
    return this.ended;
  }

  observe(raw: any): void {
    if (raw?.type === 'result') this.ended = isUncheckedActionsResult(raw);
    // `init` opens every turn, also the one a finished background task wakes.
    else if (raw?.type !== 'system' || raw.subtype === 'init') this.ended = false;
  }
}
