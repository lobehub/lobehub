import {
  HETERO_ANTIGRAVITY_LOCAL_PROXY_RUNTIME,
  HETERO_BRAIN_EGRESS_PROXY_RUNTIME,
  HETERO_BRAIN_LOCAL_PROXY_RUNTIME,
  HETERO_CODEX_LOCAL_PROXY_RUNTIME,
} from './agentRuntime';

/**
 * Provider credentials a server installs on a connected device so the
 * heterogeneous agents there (Claude Code, Codex, Antigravity) run with them
 * instead of a local interactive login. The device-control RPCs
 * `installAgentCredential`, `removeAgentCredential` and `checkAgentCredential`
 * carry these shapes.
 */

/** Heterogeneous agents that accept an installed credential. */
export type DeviceAgentCredentialProvider = 'antigravity' | 'claude-code' | 'codex';

export const DEVICE_AGENT_CREDENTIAL_PROVIDERS: readonly DeviceAgentCredentialProvider[] = [
  'claude-code',
  'codex',
  'antigravity',
];

/**
 * The secret itself. Never log, echo or persist it outside the device's
 * credential store.
 *
 * - `claude-oauth-token`: a Claude Code OAuth token, handed to the CLI as
 *   `CLAUDE_CODE_OAUTH_TOKEN`. `expiresAt` is an ISO date; once it passes the
 *   device refuses runs instead of falling back to another login.
 * - `codex-auth-json`: the full contents of a Codex `auth.json`.
 * - `antigravity-oauth-token`: the full contents of an Antigravity CLI
 *   `antigravity-oauth-token` JSON file.
 */
export type DeviceAgentCredentialSecret =
  | { expiresAt: string; token: string; type: 'claude-oauth-token' }
  | { authJson: string; type: 'codex-auth-json' }
  | { tokenJson: string; type: 'antigravity-oauth-token' };

/** A Claude Code OAuth token for one run, handed to the CLI as `CLAUDE_CODE_OAUTH_TOKEN`. */
export interface AgentRunClaudeOAuthSecret {
  /** ISO date; once it passes the device refuses the run. */
  expiresAt: string;
  token: string;
  type: 'claude-oauth-token';
}

/**
 * An Anthropic-compatible relay for one run: the CLI sends its model requests
 * to `baseUrl` with `token` (`ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN`),
 * and the relay authenticates them upstream with a credential the device never
 * holds. `token` only works through that relay and only while the run lasts.
 */
export interface AgentRunAnthropicRelaySecret {
  /** Relay origin (and optional path prefix) Claude Code uses as its API base URL. */
  baseUrl: string;
  /** ISO date the run token stops working; once it passes the device refuses the run. */
  expiresAt: string;
  token: string;
  type: 'anthropic-relay';
}

/**
 * The ChatGPT login LobeHub keeps for the person a Codex run belongs to, as
 * that run gets it: an access token without the refresh token, so nothing on
 * the device can renew the login or outlive it. Codex takes it over its
 * app-server protocol (`chatgptAuthTokens`), so only a client advertising
 * `CODEX_HOSTED_LOGIN_RUNTIME` may receive one.
 */
export interface AgentRunChatGPTTokensSecret {
  /** `chatgpt_account_id` the token was issued for. */
  accountId: string;
  /** ISO date; once it passes the device refuses the run. */
  expiresAt: string;
  /** e.g. `plus` / `pro`; Codex reads it from the token when omitted. */
  planType?: string;
  token: string;
  type: 'chatgpt-auth-tokens';
}

/** Protocols supported by an account-scoped egress proxy on a per-run loopback proxy. */
export type AgentRunLocalProxyEgressProtocol = 'http' | 'https' | 'socks5' | 'socks5h';

/**
 * Dedicated outbound proxy (e.g. a static ISP proxy) that the Brain's per-run
 * loopback credential proxy tunnels upstream provider traffic through, keeping
 * per-account IP isolation independent of the Brain host's default egress IP.
 *
 * Only a client advertising `HETERO_BRAIN_EGRESS_PROXY_RUNTIME` may receive a
 * credential carrying `egressProxy`.
 */
export interface AgentRunLocalProxyEgress {
  host: string;
  password?: string;
  port: number;
  protocol: AgentRunLocalProxyEgressProtocol;
  username?: string;
}

/**
 * A Claude Code OAuth token kept in `lh connect`'s memory only and injected by
 * an ephemeral per-run `127.0.0.1` loopback proxy. The spawned CLI receives a
 * random per-run bearer token (`ANTHROPIC_AUTH_TOKEN` + `ANTHROPIC_BASE_URL`)
 * and never sees the real OAuth token in its environment or on disk, while
 * upstream traffic leaves directly from the device's own egress IP (or through
 * `egressProxy` when assigned).
 *
 * Only a client advertising `HETERO_BRAIN_LOCAL_PROXY_RUNTIME` may receive
 * this secret; an older client rejects it as an unknown secret type.
 */
export interface AgentRunClaudeOAuthLocalProxySecret {
  /**
   * Account identifier shared across concurrent runs on the same Brain (e.g.
   * coding-plan `purchaseId`) so the per-account concurrency gate and
   * rate-limit telemetry throttle apply across threads. Defaults to a hash of
   * the OAuth token when omitted.
   */
  accountKey?: string;
  /** Optional dedicated outbound proxy for upstream Anthropic requests. */
  egressProxy?: AgentRunLocalProxyEgress;
  /** ISO date; once it passes the device refuses the run and stops proxying. */
  expiresAt: string;
  /** Maximum concurrent upstream `/v1/messages` calls per account on this Brain (defaults to 2). */
  maxConcurrency?: number;
  /**
   * When `true`, asynchronously reports upstream `anthropic-ratelimit-unified-*`
   * headers (throttled per account) and upstream `401` events back to LobeHub
   * authenticated with this run's operation JWT.
   */
  reportRateLimit?: boolean;
  token: string;
  type: 'claude-oauth-local-proxy';
  /** Optional Anthropic API origin override (defaults to `https://api.anthropic.com`). */
  upstreamBaseUrl?: string;
}

export type AgentRunCredentialSecret =
  AgentRunAnthropicRelaySecret | AgentRunClaudeOAuthLocalProxySecret | AgentRunClaudeOAuthSecret;

/**
 * A ChatGPT (Codex) access token kept in `lh connect`'s memory only and
 * injected by an ephemeral per-run `127.0.0.1` loopback proxy in front of the
 * ChatGPT Codex backend. Codex runs against the proxy as an `openai-relay`
 * provider with a random per-run bearer token, so neither the access token nor
 * a refresh token ever reaches its environment, `CODEX_HOME` or disk, while
 * upstream traffic leaves directly from the device's own egress IP.
 *
 * Only a client advertising `HETERO_CODEX_LOCAL_PROXY_RUNTIME` may receive it.
 */
export interface AgentRunCodexChatGPTLocalProxySecret {
  /** `chatgpt_account_id` the token was issued for, sent upstream as `chatgpt-account-id`. */
  accountId: string;
  /** Shared concurrency / telemetry key, e.g. the coding-plan `purchaseId`. */
  accountKey?: string;
  /** Optional dedicated outbound proxy for upstream ChatGPT Codex requests. */
  egressProxy?: AgentRunLocalProxyEgress;
  /** ISO date; once it passes the device refuses the run and stops proxying. */
  expiresAt: string;
  /** Maximum concurrent upstream `/responses` calls per account on this device (defaults to 2). */
  maxConcurrency?: number;
  token: string;
  type: 'codex-chatgpt-local-proxy';
  /** Optional upstream override (defaults to `https://chatgpt.com/backend-api/codex`). */
  upstreamBaseUrl?: string;
}

/**
 * An Antigravity (Google OAuth) access token kept in `lh connect`'s memory only
 * and injected by an ephemeral per-run `127.0.0.1` loopback proxy in front of
 * Cloud Code. `agy` runs in an isolated `--gemini-dir` holding a placeholder
 * login whose access token is the per-run bearer token, with `CLOUD_CODE_URL`
 * pointed at the proxy, so the real token never reaches its environment or disk.
 *
 * Only a client advertising `HETERO_ANTIGRAVITY_LOCAL_PROXY_RUNTIME` may receive it.
 */
export interface AgentRunAntigravityOAuthLocalProxySecret {
  /** Shared concurrency / telemetry key, e.g. the coding-plan `purchaseId`. */
  accountKey?: string;
  /** Optional dedicated outbound proxy for upstream Cloud Code requests. */
  egressProxy?: AgentRunLocalProxyEgress;
  /** Google account email the placeholder login shows (`id_token_email`). */
  email?: string;
  /** ISO date; once it passes the device refuses the run and stops proxying. */
  expiresAt: string;
  /** Maximum concurrent upstream generate calls per account on this device (defaults to 2). */
  maxConcurrency?: number;
  token: string;
  type: 'antigravity-oauth-local-proxy';
  /** Optional upstream override (defaults to `https://daily-cloudcode-pa.googleapis.com`). */
  upstreamBaseUrl?: string;
}

/**
 * An OpenAI Responses-compatible relay for one Codex run: the CLI sends its
 * model requests to `baseUrl` (the API root, e.g. `https://relay.example/v1`)
 * with `token`, through a provider the device defines for that run only. The
 * relay authenticates upstream with a credential the device never holds.
 */
export interface AgentRunOpenAIRelaySecret {
  /** Relay API root Codex uses as its provider `base_url`. */
  baseUrl: string;
  /** ISO date the run token stops working; once it passes the device refuses the run. */
  expiresAt: string;
  token: string;
  type: 'openai-relay';
}

/**
 * A Gemini-compatible relay for one Antigravity run: the CLI sends its model
 * requests to `baseUrl` with `token` (`GOOGLE_GEMINI_BASE_URL` /
 * `GEMINI_API_KEY`) through an isolated `--gemini-dir` pinned to
 * `modelProvider: "gemini"`, and the relay authenticates upstream with a
 * credential the device never holds. `token` only works through that relay
 * and only while the run lasts.
 */
export interface AgentRunGeminiRelaySecret {
  /** Relay origin (and optional path prefix) Antigravity CLI uses as `GOOGLE_GEMINI_BASE_URL`. */
  baseUrl: string;
  /** ISO date the run token stops working; once it passes the device refuses the run. */
  expiresAt: string;
  token: string;
  type: 'gemini-relay';
}

/**
 * A credential the server hands one agent run instead of installing it on the
 * device. The device uses it for that run only: it is never written to disk,
 * logged, or echoed back, and it outranks an installed credential and Claude
 * Code account routing. An expired one rejects the run, and so does a secret
 * type the device does not know: an older client never falls back to another
 * login.
 */
export type AgentRunCredential =
  | { provider: 'claude-code'; secret: AgentRunCredentialSecret }
  | {
      provider: 'codex';
      secret:
        | AgentRunChatGPTTokensSecret
        | AgentRunCodexChatGPTLocalProxySecret
        | AgentRunOpenAIRelaySecret;
    }
  | {
      provider: 'antigravity';
      secret: AgentRunAntigravityOAuthLocalProxySecret | AgentRunGeminiRelaySecret;
    };

/** Run secret types that `lh connect` serves through a per-run loopback credential proxy. */
export type AgentRunLocalProxySecretType =
  'antigravity-oauth-local-proxy' | 'claude-oauth-local-proxy' | 'codex-chatgpt-local-proxy';

/**
 * The device capability a client must advertise before it may receive `credential`, when that
 * credential is served through a loopback proxy; `undefined` for any other credential.
 */
export const localProxyRuntimeOf = (
  credential: AgentRunCredential | undefined,
): string | undefined => {
  switch (credential?.secret.type) {
    case 'claude-oauth-local-proxy': {
      return HETERO_BRAIN_LOCAL_PROXY_RUNTIME;
    }
    case 'codex-chatgpt-local-proxy': {
      return HETERO_CODEX_LOCAL_PROXY_RUNTIME;
    }
    case 'antigravity-oauth-local-proxy': {
      return HETERO_ANTIGRAVITY_LOCAL_PROXY_RUNTIME;
    }
    default: {
      return undefined;
    }
  }
};

/**
 * Every device capability a client must advertise before receiving `credential`:
 * the provider's loopback proxy runtime, plus `HETERO_BRAIN_EGRESS_PROXY_RUNTIME`
 * when the credential specifies an account-scoped `egressProxy`.
 */
export const requiredLocalProxyRuntimesOf = (
  credential: AgentRunCredential | undefined,
): string[] => {
  const base = localProxyRuntimeOf(credential);
  if (!base || !credential) return [];
  const hasEgressProxy =
    'egressProxy' in credential.secret && credential.secret.egressProxy !== undefined;
  return hasEgressProxy ? [base, HETERO_BRAIN_EGRESS_PROXY_RUNTIME] : [base];
};

/**
 * Whether `credential` keeps the account's real secret out of a run whose CLI keeps native shell
 * access (Brain-Hand `device-exec`): a loopback proxy or a server relay. A raw token is refused.
 */
export const isShellSafeRunCredential = (credential: AgentRunCredential): boolean => {
  switch (credential.secret.type) {
    case 'anthropic-relay':
    case 'antigravity-oauth-local-proxy':
    case 'claude-oauth-local-proxy':
    case 'codex-chatgpt-local-proxy':
    case 'gemini-relay':
    case 'openai-relay': {
      return true;
    }
    default: {
      return false;
    }
  }
};

export interface InstallAgentCredentialParams {
  provider: DeviceAgentCredentialProvider;
  secret: DeviceAgentCredentialSecret;
}

export interface InstallAgentCredentialResult {
  installed: true;
  provider: DeviceAgentCredentialProvider;
  /**
   * Runs on the replaced login that the device stopped first, so they could
   * not write it back over the new one. Omitted when none were running.
   */
  stoppedRuns?: number;
}

export interface RemoveAgentCredentialParams {
  provider: DeviceAgentCredentialProvider;
}

export interface RemoveAgentCredentialResult {
  /** `false` when nothing was installed; removing twice is not an error. */
  removed: boolean;
}

export interface CheckAgentCredentialParams {
  provider: DeviceAgentCredentialProvider;
  /**
   * A secret to check instead of the installed one. The device probes it
   * without reading or changing its credential store; `installed` in the
   * result still reports whether a credential is installed on disk. Only
   * `claude-oauth-token` is supported; any other secret answers `ok: false`.
   */
  secret?: DeviceAgentCredentialSecret;
}

export interface CheckAgentCredentialResult {
  checkedAt: string;
  /**
   * `true` only when the device checked the `secret` passed in the params
   * rather than its installed store. Lets the server tell a client that
   * understands per-run credentials from an older one that ignored `secret`
   * and checked its store instead.
   */
  checkedProvidedSecret?: true;
  /** ISO date the installed credential stops working, when it declares one. */
  expiresAt?: string;
  installed: boolean;
  /** The provider accepted the credential on a call that spends no model quota. */
  ok: boolean;
  /** Why `ok` is false (or a caveat when true). Never contains the secret. */
  reason?: string;
}

/**
 * Why a device client that cannot hold installed credentials refuses the
 * agent-credential RPCs. Shared so the server can tell "unsupported" apart.
 */
export const AGENT_CREDENTIAL_UNSUPPORTED_MESSAGE =
  'This device client does not support installed agent credentials';

/**
 * Prefix of every error the device's agent-credential handlers return, so the
 * server can tell a device-side failure from a gateway / transport one.
 */
export const AGENT_CREDENTIAL_ERROR_PREFIX = 'Agent credential error:';
