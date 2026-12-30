import type { QuotaAccountIdentity } from '../quota/types';

/** Decode a JWT payload segment (base64url) without verifying the signature. */
const decodeJwtPayload = (jwt: string): Record<string, unknown> | null => {
  const parts = jwt.split('.');
  if (parts.length < 2) return null;
  try {
    const b64 = parts[1].replaceAll('-', '+').replaceAll('_', '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const json = Buffer.from(b64 + pad, 'base64').toString('utf8');
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
};

/** `claude_max` → `max`, `claude_pro` → `pro`, else the raw value. */
const normalizeClaudePlan = (organizationType?: string): string | undefined => {
  if (!organizationType) return undefined;
  return organizationType.startsWith('claude_')
    ? organizationType.slice('claude_'.length)
    : organizationType;
};

/**
 * Parse the account identity from `~/.claude.json` (`oauthAccount` block). This
 * is the only place Claude Code records the account UUID + email; the OAuth
 * credential blob itself carries no identity.
 */
export const parseClaudeAccountIdentity = (claudeJsonText: string): QuotaAccountIdentity | null => {
  let parsed: { oauthAccount?: Record<string, unknown> };
  try {
    parsed = JSON.parse(claudeJsonText) as { oauthAccount?: Record<string, unknown> };
  } catch {
    return null;
  }
  const a = parsed.oauthAccount;
  if (!a || typeof a.accountUuid !== 'string') return null;

  const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
  return {
    displayName: str(a.displayName),
    email: str(a.emailAddress),
    externalAccountId: a.accountUuid,
    organizationId: str(a.organizationUuid),
    planTier: normalizeClaudePlan(str(a.organizationType)),
    rateLimitTier: str(a.organizationRateLimitTier) ?? str(a.userRateLimitTier),
  };
};

/** Non-identity plan hints from the credential blob (`claudeAiOauth`). */
export const parseClaudeCredentialPlan = (
  credentialsJsonText: string,
): Pick<QuotaAccountIdentity, 'planTier' | 'rateLimitTier'> & { expiresAt?: number } => {
  try {
    const parsed = JSON.parse(credentialsJsonText) as {
      claudeAiOauth?: { expiresAt?: unknown; rateLimitTier?: unknown; subscriptionType?: unknown };
    };
    const o = parsed.claudeAiOauth ?? {};
    return {
      expiresAt: typeof o.expiresAt === 'number' ? o.expiresAt : undefined,
      planTier: typeof o.subscriptionType === 'string' ? o.subscriptionType : undefined,
      rateLimitTier: typeof o.rateLimitTier === 'string' ? o.rateLimitTier : undefined,
    };
  } catch {
    return {};
  }
};

/**
 * ChatGPT plans whose `chatgpt_account_id` names a shared workspace rather than
 * one person: every seat of a Team/Business/Enterprise/Edu workspace signs in
 * with the same one, while each seat has its own Codex limits.
 */
const isCodexWorkspacePlan = (planTier?: string): boolean =>
  !!planTier && /team|business|enterprise|edu/i.test(planTier);

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

/**
 * Parse the account identity from `~/.codex/auth.json`. The account id is a
 * top-level field; email/plan live inside the (unverified) `id_token` JWT.
 *
 * `tokens.account_id` is the ChatGPT workspace (Codex writes it from the
 * token's `chatgpt_account_id`). On a personal plan that workspace is the
 * person's own, so it stays the account id. On a workspace plan it is shared
 * by every seat, so the seat is keyed by its member id instead and the
 * workspace becomes `organizationId` — otherwise all seats would merge into
 * one account whose quota no single login actually has.
 */
export const parseCodexAccountIdentity = (authJsonText: string): QuotaAccountIdentity | null => {
  let parsed: { tokens?: { account_id?: unknown; id_token?: unknown } };
  try {
    parsed = JSON.parse(authJsonText) as { tokens?: { account_id?: unknown; id_token?: unknown } };
  } catch {
    return null;
  }
  const tokens = parsed.tokens;
  if (!tokens) return null;

  const claims = typeof tokens.id_token === 'string' ? decodeJwtPayload(tokens.id_token) : null;

  const auth = (claims?.['https://api.openai.com/auth'] ?? {}) as Record<string, unknown>;
  const profile = (claims?.['https://api.openai.com/profile'] ?? {}) as Record<string, unknown>;
  const email = nonEmpty(claims?.email) ?? nonEmpty(profile.email);
  const planTier = nonEmpty(auth.chatgpt_plan_type);
  const workspaceId = nonEmpty(tokens.account_id) ?? nonEmpty(auth.chatgpt_account_id);

  let externalAccountId = workspaceId;
  let organizationId: string | undefined;
  if (workspaceId && isCodexWorkspacePlan(planTier)) {
    // Codex only trusts the member id when it belongs to the selected workspace.
    const memberId =
      nonEmpty(auth.chatgpt_account_id) === workspaceId
        ? nonEmpty(auth.chatgpt_account_user_id)
        : undefined;
    const userId = nonEmpty(auth.chatgpt_user_id) ?? nonEmpty(auth.user_id);
    const seatId = memberId ?? (userId ? `${userId}__${workspaceId}` : undefined);
    if (seatId) {
      externalAccountId = seatId;
      organizationId = workspaceId;
    }
  }
  if (!externalAccountId && !email) return null;

  return {
    email,
    externalAccountId,
    ...(organizationId && { organizationId }),
    planTier,
  };
};
