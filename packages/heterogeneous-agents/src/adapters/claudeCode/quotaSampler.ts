import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

import { buildClaudeQuotaWindows } from '../../quota/readings';
import type { QuotaLimitReading } from '../../quota/types';
import { parseClaudeAccountIdentity } from '../../quota-sampler/identity';
import { mapClaudeRateLimitHeadersToReadings } from '../../quota-sampler/rateLimitHeaders';
import { createQuotaCacheKey, QuotaSnapshotCache } from '../../quota-sampler/snapshotCache';
import type { ClaudeUsagePayload } from '../../quota-sampler/usageApi';
import { mapClaudeUsageToReadings } from '../../quota-sampler/usageApi';
import type { ClaudeCodeQuotaSnapshot, ClaudeCodeQuotaUnavailableReason } from './quota';
import type { ClaudeCodeExternalRoutingEnvKey } from './quotaRouting';
import {
  CLAUDE_CODE_EXTERNAL_ROUTING_ENV_KEYS,
  isClaudeCodeRoutingFlagEnabled,
} from './quotaRouting';

/**
 * How long a sampler host's snapshot cache may serve a Claude quota reading
 * without re-hitting the usage API. Kept just under the UI's 2-minute
 * auto-refresh cadence so every scheduled poll observes fresh data, while
 * bursts (multiple renderers / rapid re-mounts) still coalesce.
 */
export const CLAUDE_CODE_QUOTA_FRESH_MS = 90_000;

const OAUTH_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
// The usage endpoint is the Claude Code `/usage` API; it requires the CLI's
// OAuth beta header and rejects unknown clients, so mirror the CLI contract.
const OAUTH_BETA_HEADER = 'oauth-2025-04-20';
const OAUTH_USER_AGENT = 'claude-cli/2.1.198 (external, cli)';
const USAGE_TIMEOUT_MS = 10_000;

/**
 * A `claude setup-token` token (`CLAUDE_CODE_OAUTH_TOKEN`) carries only the
 * `user:inference` scope, so `/api/oauth/usage` rejects it (403). Its quota is
 * read from the `anthropic-ratelimit-unified-*` headers of one minimal
 * Messages request instead — the smallest model and a single output token, so
 * each probe spends as little of the quota it measures as possible.
 */
const MESSAGES_URL = 'https://api.anthropic.com/v1/messages';
const MESSAGES_PROBE_MODEL = 'claude-haiku-5-5';
const MESSAGES_BETA_HEADER = 'oauth-2025-04-20,claude-code-20250219';
const ANTHROPIC_VERSION = '2023-06-01';
// OAuth inference is only accepted for requests that identify as Claude Code.
const CLAUDE_CODE_SYSTEM_PROMPT = "You are Claude Code, Anthropic's official CLI for Claude.";
const OAUTH_TOKEN_ENV_KEY = 'CLAUDE_CODE_OAUTH_TOKEN';

const KEYCHAIN_SERVICE = 'Claude Code-credentials';
const KEYCHAIN_TIMEOUT_MS = 3000;

/**
 * The macOS Keychain item the CLI stores a login under. The default profile
 * uses the bare service name; a `CLAUDE_CONFIG_DIR` profile gets its own item,
 * suffixed with the first 8 hex chars of the SHA-256 of the (NFC) dir path —
 * so two profiles never share, or overwrite, one login.
 */
export const claudeCodeKeychainService = (configDir?: string | null): string =>
  configDir
    ? `${KEYCHAIN_SERVICE}-${createHash('sha256')
        .update(configDir.normalize('NFC'))
        .digest('hex')
        .slice(0, 8)}`
    : KEYCHAIN_SERVICE;

// Same trio the session spawn strips from inherited env: when an agent
// explicitly configures one of these, `claude` runs on API-key/base-url auth
// and the subscription quota below does not apply to it.
const EXTERNAL_AUTH_ENV_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
] as const;

/**
 * Unlike the API-key trio (stripped from the inherited spawn env, so only the
 * agent's own env matters), routing flags inherited from the desktop process
 * DO reach the spawned CLI. Mirror the spawn-env merge: the agent env is
 * spread last and wins — even to disable an inherited flag — and the process
 * env fills the gaps.
 */
const effectiveRoutingFlag = (
  options: FetchClaudeCodeQuotaOptions,
  key: ClaudeCodeExternalRoutingEnvKey,
): string | undefined => (options.env && key in options.env ? options.env[key] : process.env[key]);

export interface FetchClaudeCodeQuotaOptions {
  claudeConfigDirPath?: string | null;
  /**
   * Agent-configured env overrides. A plain record rather than
   * `NodeJS.ProcessEnv`: the root app augments `ProcessEnv` with required
   * keys, which would make callers' partial env objects unassignable.
   */
  env?: Record<string, string | undefined>;
  /** Bypass the fresh window of the shared setup-token probe cache. */
  force?: boolean;
}

interface ClaudeOAuthCredentials {
  accessToken: string;
  /** Unix ms timestamp; absent in older credential formats. */
  expiresAt?: number;
}

type CredentialLookup =
  | { credentials: ClaudeOAuthCredentials; state: 'ok' }
  | { state: 'expired' }
  | { state: 'not-found' };

const baseSnapshot = () => ({
  provider: 'claude-code' as const,
  scopedWeekly: null,
  session: null,
  updatedAt: Date.now(),
  weekly: null,
});

const errorSnapshot = (message: string): ClaudeCodeQuotaSnapshot => ({
  ...baseSnapshot(),
  error: message,
  status: 'error',
});

const unavailableSnapshot = (
  reason: ClaudeCodeQuotaUnavailableReason,
  message: string,
): ClaudeCodeQuotaSnapshot => ({
  ...baseSnapshot(),
  error: message,
  reason,
  status: 'unavailable',
});

/**
 * Anthropic answers a request from a blocked network or region with a 403
 * `forbidden` error ("Request not allowed") before it ever looks at the token,
 * so it says nothing about the login. A 403 for a bad token carries an auth /
 * permission error type instead.
 */
const isRequestBlocked = async (response: Response) => {
  try {
    const body = (await response.json()) as { error?: { type?: unknown } };
    return body?.error?.type === 'forbidden';
  } catch {
    return false;
  }
};

const parseCredentialsJson = (raw: string): ClaudeOAuthCredentials | null => {
  try {
    const parsed = JSON.parse(raw) as {
      claudeAiOauth?: { accessToken?: unknown; expiresAt?: unknown };
    };
    const oauth = parsed?.claudeAiOauth;
    if (!oauth || typeof oauth.accessToken !== 'string' || !oauth.accessToken) return null;

    return {
      accessToken: oauth.accessToken,
      ...(typeof oauth.expiresAt === 'number' && Number.isFinite(oauth.expiresAt)
        ? { expiresAt: oauth.expiresAt }
        : {}),
    };
  } catch {
    return null;
  }
};

const readKeychainCredentials = async (
  configDir?: string | null,
): Promise<ClaudeOAuthCredentials | null> => {
  if (process.platform !== 'darwin') return null;

  return new Promise((resolve) => {
    execFile(
      'security',
      ['find-generic-password', '-s', claudeCodeKeychainService(configDir), '-w'],
      { timeout: KEYCHAIN_TIMEOUT_MS },
      (error, stdout) => {
        resolve(error ? null : parseCredentialsJson(stdout.trim()));
      },
    );
  });
};

const readFileCredentials = async (configDir: string): Promise<ClaudeOAuthCredentials | null> => {
  try {
    return parseCredentialsJson(await readFile(path.join(configDir, '.credentials.json'), 'utf8'));
  } catch {
    return null;
  }
};

const asNonEmpty = (value: string | null | undefined): string | null =>
  typeof value === 'string' && value.trim().length > 0 ? value : null;

/**
 * The config dir the spawned CLI would resolve: the explicit option, then the
 * agent's session env (spread last onto the spawn env, so it wins), then the
 * env inherited from the desktop process.
 */
const resolveExplicitConfigDir = (options: FetchClaudeCodeQuotaOptions): string | null =>
  asNonEmpty(options.claudeConfigDirPath) ??
  asNonEmpty(options.env?.CLAUDE_CONFIG_DIR) ??
  asNonEmpty(process.env.CLAUDE_CONFIG_DIR);

/** The config dir the CLI reads `settings.json` / `.credentials.json` from. */
const resolveConfigDir = (options: FetchClaudeCodeQuotaOptions): string =>
  resolveExplicitConfigDir(options) ?? path.join(homedir(), '.claude');

const readSettingsOAuthToken = async (configDir: string): Promise<string | null> => {
  try {
    const parsed = JSON.parse(await readFile(path.join(configDir, 'settings.json'), 'utf8')) as {
      env?: Record<string, unknown> | null;
    };
    const value = parsed?.env?.[OAUTH_TOKEN_ENV_KEY];
    return typeof value === 'string' ? (asNonEmpty(value)?.trim() ?? null) : null;
  } catch {
    return null;
  }
};

/**
 * The long-lived `CLAUDE_CODE_OAUTH_TOKEN` the CLI would authenticate with, if
 * any: the agent's own env first, then the profile's `settings.json` `env`,
 * then the env inherited from the host process. When the CLI has one it no
 * longer uses — or refreshes — the `.credentials.json` login, so that login
 * must not decide the quota either.
 */
export const resolveClaudeCodeOAuthToken = async (
  options: FetchClaudeCodeQuotaOptions,
): Promise<string | null> =>
  asNonEmpty(options.env?.[OAUTH_TOKEN_ENV_KEY])?.trim() ??
  (await readSettingsOAuthToken(resolveConfigDir(options))) ??
  asNonEmpty(process.env[OAUTH_TOKEN_ENV_KEY])?.trim() ??
  null;

const isExpired = (credentials: ClaudeOAuthCredentials) =>
  typeof credentials.expiresAt === 'number' && credentials.expiresAt <= Date.now();

/**
 * Locate the freshest Claude Code OAuth login. Access tokens are short-lived
 * and only the `claude` CLI may rotate them (refreshing here would race the
 * CLI's own refresh-token rotation and could log the user out), so an expired
 * credential is reported as such instead of being refreshed.
 *
 * A custom `CLAUDE_CONFIG_DIR` is an isolated CLI profile: `claude` ignores
 * the default Keychain / `~/.claude` login there (with a fresh default login
 * and an empty custom dir, `claude auth status` reports logged out). So when
 * one is configured, only that profile's own Keychain item and credentials
 * file are consulted — falling back to the default login would show another
 * account's quota.
 */
const readClaudeOAuthCredentials = async (
  options: FetchClaudeCodeQuotaOptions,
): Promise<CredentialLookup> => {
  const explicitDir = resolveExplicitConfigDir(options);
  const candidates: ClaudeOAuthCredentials[] = [];

  const fromKeychain = await readKeychainCredentials(explicitDir);
  if (fromKeychain) candidates.push(fromKeychain);

  const fromFile = await readFileCredentials(resolveConfigDir(options));
  if (fromFile) candidates.push(fromFile);

  if (candidates.length === 0) return { state: 'not-found' };

  const fresh = candidates.find((credentials) => !isExpired(credentials));
  return fresh ? { credentials: fresh, state: 'ok' } : { state: 'expired' };
};

/**
 * Whether the profile a spawn with these options would use holds a login at
 * all. An expired access token still counts: the CLI refreshes it on its own,
 * so only a profile with no credential anywhere is signed out.
 */
export const hasClaudeCodeLogin = async (options: FetchClaudeCodeQuotaOptions): Promise<boolean> =>
  (await readClaudeOAuthCredentials(options)).state !== 'not-found';

/**
 * Read the account identity for DB persistence. `~/.claude.json` (or the
 * explicit profile dir's copy) carries `oauthAccount`; the credential blob
 * itself has no identity. Best-effort — quota still works without it.
 */
/**
 * Identity of the login a spawn with this env would actually use — pure local
 * file read (no usage-API call), so it is safe to invoke once per run for
 * usage→account attribution.
 */
export const readClaudeCodeIdentity = async (options: FetchClaudeCodeQuotaOptions) =>
  readAccountIdentity(options);

const readAccountIdentity = async (options: FetchClaudeCodeQuotaOptions) => {
  const explicit = resolveExplicitConfigDir(options);
  const candidates = explicit
    ? [path.join(explicit, '.claude.json')]
    : [path.join(homedir(), '.claude.json')];
  for (const file of candidates) {
    try {
      const identity = parseClaudeAccountIdentity(await readFile(file, 'utf8'));
      if (identity) return identity;
    } catch {
      /* try next */
    }
  }
  return null;
};

/** What one setup-token probe tells about the token, before any profile is involved. */
interface TokenQuotaProbe {
  error: string | null;
  /** `anthropic-organization-id` of the response: the org the token answered for. */
  organizationId: string | null;
  readings: QuotaLimitReading[];
  reason?: ClaudeCodeQuotaUnavailableReason;
  status: 'error' | 'ok' | 'unavailable';
  updatedAt: number;
}

const probeError = (error: string): TokenQuotaProbe => ({
  error,
  organizationId: null,
  readings: [],
  status: 'error',
  updatedAt: Date.now(),
});

const probeUnavailable = (
  reason: ClaudeCodeQuotaUnavailableReason,
  error: string,
): TokenQuotaProbe => ({ ...probeError(error), reason, status: 'unavailable' });

/**
 * Probe the quota of a `CLAUDE_CODE_OAUTH_TOKEN` login from the rate-limit
 * headers of one minimal Messages request. A 429 still carries the headers —
 * an exhausted window is a valid reading, not an error. The token never enters
 * a message: every error here names only the HTTP status.
 */
const probeTokenQuota = async (token: string): Promise<TokenQuotaProbe> => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), USAGE_TIMEOUT_MS);

  try {
    const response = await fetch(MESSAGES_URL, {
      body: JSON.stringify({
        max_tokens: 1,
        messages: [{ content: 'hi', role: 'user' }],
        model: MESSAGES_PROBE_MODEL,
        system: [{ text: CLAUDE_CODE_SYSTEM_PROMPT, type: 'text' }],
      }),
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'User-Agent': OAUTH_USER_AGENT,
        'anthropic-beta': MESSAGES_BETA_HEADER,
        'anthropic-version': ANTHROPIC_VERSION,
        'x-app': 'cli',
      },
      method: 'POST',
      signal: controller.signal,
    });

    if (response.status === 403 && (await isRequestBlocked(response))) {
      return probeUnavailable(
        'request-blocked',
        'Anthropic API blocked the request from this network (403)',
      );
    }

    if (response.status === 401 || response.status === 403) {
      return probeUnavailable(
        'credentials-expired',
        `Anthropic API rejected the Claude Code OAuth token (${response.status})`,
      );
    }

    if (!response.ok && response.status !== 429) {
      return probeError(`Anthropic API returned ${response.status}`);
    }

    const capturedAt = Date.now();
    const readings = mapClaudeRateLimitHeadersToReadings(response.headers, capturedAt);
    const organizationId = response.headers.get('anthropic-organization-id');
    // The response body is irrelevant; release the connection.
    await response.body?.cancel().catch(() => {});

    if (readings.length === 0) {
      return probeError(
        response.status === 429
          ? 'Anthropic API rate-limited the quota probe (429) without reporting quota'
          : 'Anthropic API response carried no quota headers',
      );
    }

    return { error: null, organizationId, readings, status: 'ok', updatedAt: capturedAt };
  } catch (error) {
    if (controller.signal.aborted) {
      return probeError('Anthropic API request timed out');
    }

    return probeError(error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timeout);
  }
};

// Desktop account profiles symlink one shared `settings.json`, so every profile
// can resolve the same token. Probe each token once per fresh window, keyed by
// its hash (never the plaintext), and attribute the result per profile below.
const createTokenProbeCache = () =>
  new QuotaSnapshotCache<TokenQuotaProbe>({ freshMs: CLAUDE_CODE_QUOTA_FRESH_MS });
let tokenProbeCache = createTokenProbeCache();

/** Forget every cached setup-token probe (tests; a host resetting its state). */
export const clearClaudeCodeTokenProbeCache = () => {
  tokenProbeCache = createTokenProbeCache();
};

// An individual plan's organization has exactly one member, so the org the
// token answered for identifies the account. A team / enterprise org is shared
// by its members and the response names no account, so it proves nothing.
const INDIVIDUAL_PLAN_TIERS = new Set(['max', 'pro', 'ultra']);

const fetchQuotaFromRateLimitHeaders = async (
  token: string,
  options: FetchClaudeCodeQuotaOptions,
): Promise<ClaudeCodeQuotaSnapshot> => {
  const probe = await tokenProbeCache.get(
    createQuotaCacheKey('claude-code-setup-token', token),
    () => probeTokenQuota(token),
    { force: options.force },
  );

  if (probe.status === 'unavailable') {
    return unavailableSnapshot(probe.reason ?? 'credentials-expired', probe.error ?? '');
  }
  if (probe.status === 'error') {
    return errorSnapshot(probe.error ?? 'Anthropic API quota probe failed');
  }

  const windows = buildClaudeQuotaWindows(probe.readings, Date.now());
  // `.claude.json` names the profile's interactive login, which the token may
  // not belong to. Attribute the reading to it only when the token provably
  // answered for that login's own account; unverifiable → no identity.
  const identity = await readAccountIdentity(options);
  const identityMatchesToken =
    !!identity?.organizationId &&
    identity.organizationId === probe.organizationId &&
    INDIVIDUAL_PLAN_TIERS.has(identity.planTier ?? '');

  return {
    error: null,
    identity: identityMatchesToken ? identity : null,
    provider: 'claude-code',
    readings: probe.readings,
    scopedWeekly: windows.scopedWeekly,
    session: windows.session,
    status: 'ok',
    updatedAt: probe.updatedAt,
    weekly: windows.weekly,
  };
};

export const fetchClaudeCodeQuota = async (
  options: FetchClaudeCodeQuotaOptions = {},
): Promise<ClaudeCodeQuotaSnapshot> => {
  const externalAuthKey =
    EXTERNAL_AUTH_ENV_KEYS.find((key) => asNonEmpty(options.env?.[key])) ??
    CLAUDE_CODE_EXTERNAL_ROUTING_ENV_KEYS.find((key) =>
      isClaudeCodeRoutingFlagEnabled(effectiveRoutingFlag(options, key)),
    );
  if (externalAuthKey) {
    return unavailableSnapshot(
      'external-auth',
      `Subscription quota does not apply when ${externalAuthKey} is configured`,
    );
  }

  const oauthToken = await resolveClaudeCodeOAuthToken(options);
  if (oauthToken) return fetchQuotaFromRateLimitHeaders(oauthToken, options);

  const lookup = await readClaudeOAuthCredentials(options);
  if (lookup.state === 'not-found') {
    return unavailableSnapshot('credentials-not-found', 'Claude Code login credentials not found');
  }
  if (lookup.state === 'expired') {
    return unavailableSnapshot('credentials-expired', 'Claude Code login has expired');
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), USAGE_TIMEOUT_MS);

  try {
    const response = await fetch(OAUTH_USAGE_URL, {
      headers: {
        'Authorization': `Bearer ${lookup.credentials.accessToken}`,
        'Content-Type': 'application/json',
        'User-Agent': OAUTH_USER_AGENT,
        'anthropic-beta': OAUTH_BETA_HEADER,
      },
      signal: controller.signal,
    });

    if (response.status === 403 && (await isRequestBlocked(response))) {
      return unavailableSnapshot(
        'request-blocked',
        'Anthropic usage API blocked the request from this network (403)',
      );
    }

    if (response.status === 401 || response.status === 403) {
      return unavailableSnapshot(
        'credentials-expired',
        `Anthropic usage API rejected the Claude Code login (${response.status})`,
      );
    }

    if (!response.ok) {
      return errorSnapshot(`Anthropic usage API returned ${response.status}`);
    }

    const payload = (await response.json()) as ClaudeUsagePayload;
    const capturedAt = Date.now();
    // The panel windows are projected from the same readings we persist, so a
    // limit can never render live yet go missing from the account's history.
    const readings = mapClaudeUsageToReadings(payload, capturedAt);
    const windows = buildClaudeQuotaWindows(readings, capturedAt);

    return {
      error: null,
      identity: await readAccountIdentity(options),
      provider: 'claude-code',
      readings,
      scopedWeekly: windows.scopedWeekly,
      session: windows.session,
      status: 'ok',
      updatedAt: capturedAt,
      weekly: windows.weekly,
    };
  } catch (error) {
    if (controller.signal.aborted) {
      return errorSnapshot('Anthropic usage API request timed out');
    }

    return errorSnapshot(error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timeout);
  }
};
