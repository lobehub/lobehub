import { createHash } from 'node:crypto';

import type {
  AgentOutputSecret,
  AgentOutputSecretKind,
} from '@/business/server/agentOutputSecrets';

/**
 * Anthropic credentials: `sk-ant-oat01-…` (Claude Code OAuth access token),
 * `sk-ant-api03-…` (API key) and any other `sk-ant-<kind><nn>-…` token.
 */
const ANTHROPIC_SECRET = /sk-ant-([a-z]{3})\d{2}-[\w-]{20,}/g;

/** Google OAuth access tokens used by Antigravity (`ya29.…`). */
const GOOGLE_OAUTH_ACCESS = /(?<![\w-])ya29\.[\w.-]{20,}/g;

/** Google OAuth refresh tokens used by Antigravity (`1//…`). */
const GOOGLE_OAUTH_REFRESH = /(?<![\w/:])1\/\/[\w-]{20,}/g;

/** OpenAI scoped API keys (`sk-proj-…`, `sk-svcacct-…`, `sk-admin-…`, `sk-none-…`). */
const OPENAI_API_KEY = /(?<![\w-])sk-(?:proj|svcacct|admin|none)-[\w-]{20,}/g;

/** OpenAI / ChatGPT Codex OAuth refresh tokens (`rt_…`). */
const OPENAI_CODEX_REFRESH = /(?<![\w-])rt_[\w.-]{20,}/g;

/** Compact three-part JWT; only redacted when its payload belongs to OpenAI / ChatGPT auth. */
const JWT_TOKEN = /(?<![\w-])eyJ[\w-]{8,}\.eyJ[\w-]{16,}\.[\w-]{16,}/g;

export const REDACTED_SECRET = '[redacted credential]';

const anthropicKindOf = (prefix: string): AgentOutputSecretKind =>
  prefix === 'oat'
    ? 'anthropic-oauth-token'
    : prefix === 'api'
      ? 'anthropic-api-key'
      : 'anthropic-token';

/** First 16 hex characters of the secret's SHA-256: enough to match it, useless to replay it. */
export const fingerprintSecret = (secret: string) =>
  createHash('sha256').update(secret).digest('hex').slice(0, 16);

const isOpenAICodexJwt = (token: string): boolean => {
  const payloadSegment = token.split('.')[1];
  if (!payloadSegment) return false;
  try {
    const payload = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
    if ('https://api.openai.com/auth' in payload) return true;
    const iss = typeof payload.iss === 'string' ? payload.iss : '';
    return iss.startsWith('https://auth.openai.com') || iss.startsWith('https://auth0.openai.com');
  } catch {
    return false;
  }
};

const recordMatch = (
  match: string,
  kind: AgentOutputSecretKind,
  found: Map<string, AgentOutputSecret>,
) => {
  const fingerprint = fingerprintSecret(match);
  found.set(fingerprint, { fingerprint, kind });
  return REDACTED_SECRET;
};

const redactString = (text: string, found: Map<string, AgentOutputSecret>) => {
  const hasAnthropic = text.includes('sk-ant-');
  const hasGoogleAccess = text.includes('ya29.');
  const hasGoogleRefresh = text.includes('1//');
  const hasOpenAiKey = text.includes('sk-');
  const hasCodexRefresh = text.includes('rt_');
  const hasJwt = text.includes('eyJ');

  if (
    !hasAnthropic &&
    !hasGoogleAccess &&
    !hasGoogleRefresh &&
    !hasOpenAiKey &&
    !hasCodexRefresh &&
    !hasJwt
  ) {
    return text;
  }

  let out = text;
  if (hasAnthropic) {
    out = out.replaceAll(ANTHROPIC_SECRET, (match, prefix: string) =>
      recordMatch(match, anthropicKindOf(prefix), found),
    );
  }
  if (hasGoogleAccess) {
    out = out.replaceAll(GOOGLE_OAUTH_ACCESS, (match) =>
      recordMatch(match, 'google-oauth-access-token', found),
    );
  }
  if (hasGoogleRefresh) {
    out = out.replaceAll(GOOGLE_OAUTH_REFRESH, (match) =>
      recordMatch(match, 'google-oauth-refresh-token', found),
    );
  }
  if (hasOpenAiKey) {
    out = out.replaceAll(OPENAI_API_KEY, (match) => recordMatch(match, 'openai-api-key', found));
  }
  if (hasCodexRefresh) {
    out = out.replaceAll(OPENAI_CODEX_REFRESH, (match) =>
      recordMatch(match, 'openai-codex-refresh-token', found),
    );
  }
  if (hasJwt) {
    out = out.replaceAll(JWT_TOKEN, (match) =>
      isOpenAICodexJwt(match) ? recordMatch(match, 'openai-codex-jwt', found) : match,
    );
  }
  return out;
};

const redactValue = (value: unknown, found: Map<string, AgentOutputSecret>): unknown => {
  if (typeof value === 'string') return redactString(value, found);
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const redacted = redactValue(item, found);
      if (redacted !== item) changed = true;
      return redacted;
    });
    return changed ? next : value;
  }
  if (value && typeof value === 'object') {
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const redacted = redactValue(item, found);
      if (redacted !== item) changed = true;
      next[key] = redacted;
    }
    return changed ? next : value;
  }
  return value;
};

/**
 * Replace every credential in an ingest batch before it is stored, traced or
 * streamed — an agent asked to print its environment must not put a login
 * into the conversation. Untouched values keep their identity, so a batch
 * without secrets comes back as the same array.
 */
export const redactOutputSecrets = <T>(
  events: T[],
): { events: T[]; secrets: AgentOutputSecret[] } => {
  const found = new Map<string, AgentOutputSecret>();
  const redacted = redactValue(events, found) as T[];
  return { events: redacted, secrets: [...found.values()] };
};
