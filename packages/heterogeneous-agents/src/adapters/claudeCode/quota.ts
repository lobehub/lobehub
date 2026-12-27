import type { HeteroQuotaWindow } from '../../quota/snapshot';
import type { QuotaAccountIdentity, QuotaLimitReading } from '../../quota/types';

/**
 * Why the quota can't be shown. `external-auth` means the agent is configured
 * with an API key / custom base url, so subscription quota does not apply;
 * the credential reasons mean no fresh OAuth login was found on this machine;
 * `request-blocked` means Anthropic refused the sampling machine's network
 * (region / missing proxy) before checking the login.
 */
export type ClaudeCodeQuotaUnavailableReason =
  | 'credentials-expired'
  | 'credentials-not-found'
  | 'external-auth'
  | 'request-blocked'
  | 'unsupported-client';

export interface ClaudeCodeScopedWeekly {
  /** Display name of the model the window is scoped to, e.g. "Fable". */
  modelName: string;
  window: HeteroQuotaWindow;
}

/** Account identity resolved from the local CLI config, for DB persistence. */
export type ClaudeCodeAccountIdentity = QuotaAccountIdentity;

/**
 * A Claude Code login on one machine. `configDir: null` is the default login
 * (no `CLAUDE_CONFIG_DIR` override); otherwise the account's own profile.
 */
export interface ClaudeCodeLocalAccount {
  configDir: string | null;
  identity: ClaudeCodeAccountIdentity;
}

/** Which local login a run for one provider account must spawn with. */
export type ClaudeCodeAccountResolution =
  { kind: 'default' } | { configDir: string; kind: 'profile' } | { kind: 'missing' };

/** One raw limit reading, for fossilizing into the quota data layer. */
export type ClaudeCodeQuotaReading = QuotaLimitReading;

export interface ClaudeCodeQuotaSnapshot {
  error: string | null;
  /** Present when `status === 'ok'` and the local config carries an account. */
  identity?: ClaudeCodeAccountIdentity | null;
  provider: 'claude-code';
  /** Flat limit readings for DB persistence (mirrors `session`/`weekly`/scoped). */
  readings?: ClaudeCodeQuotaReading[];
  reason?: ClaudeCodeQuotaUnavailableReason;
  /** Model-scoped weekly window (e.g. Fable/Opus), when the plan reports one. */
  scopedWeekly: ClaudeCodeScopedWeekly | null;
  session: HeteroQuotaWindow | null;
  status: 'error' | 'ok' | 'unavailable';
  updatedAt: number;
  weekly: HeteroQuotaWindow | null;
}
