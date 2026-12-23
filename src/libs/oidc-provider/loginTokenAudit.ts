import {
  type LoginTokenKind,
  type LoginTokenSurface,
  type LoginTokenVerdict,
  recordLoginToken,
} from '@lobechat/observability-otel/modules/login-token';
import type { JWTPayload } from 'jose';

import {
  HETERO_OPERATION_JWT_AUDIENCE,
  HETERO_OPERATION_JWT_ISSUER,
  HETERO_OPERATION_JWT_PURPOSE,
} from '@/libs/trpc/utils/internalJwt';

import { API_AUDIENCE, businessAudiences } from './businessResources';
import { legacyOidcIssuerUrl, oidcIssuerUrl } from './issuer';

const checkIssuerAndAudience = (
  { aud, iss }: JWTPayload,
  issuers: string[],
  audiences: string[],
): LoginTokenVerdict => {
  if (!iss) return 'issuer_missing';
  if (!issuers.includes(iss)) return 'issuer_unexpected';
  const presented = [aud ?? []].flat();
  if (presented.length === 0) return 'audience_missing';
  return presented.every((it) => audiences.includes(it)) ? 'pass' : 'audience_unexpected';
};

/**
 * What a check of issuer, audience and purpose would say about a token `validateOIDCJWT` accepts
 * today. Each kind the server signs as a login has its own rule: a sandbox token carries neither
 * an issuer nor an audience, so its purpose is all there is to check.
 */
const inspectLoginToken = (
  payload: JWTPayload,
): { kind: LoginTokenKind; verdict: LoginTokenVerdict } => {
  switch (payload.purpose) {
    case undefined: {
      return {
        kind: 'access',
        verdict: checkIssuerAndAudience(
          payload,
          [oidcIssuerUrl(), legacyOidcIssuerUrl()],
          [API_AUDIENCE, ...businessAudiences()],
        ),
      };
    }
    case 'cli-sandbox': {
      return { kind: 'cli_sandbox', verdict: 'pass' };
    }
    case HETERO_OPERATION_JWT_PURPOSE: {
      return {
        kind: 'hetero_operation',
        verdict: checkIssuerAndAudience(
          payload,
          [HETERO_OPERATION_JWT_ISSUER],
          [HETERO_OPERATION_JWT_AUDIENCE],
        ),
      };
    }
    default: {
      return { kind: 'unknown', verdict: 'purpose_unknown' };
    }
  }
};

const LOG_INTERVAL_MS = 10 * 60_000;
const MAX_REMEMBERED_FINDINGS = 200;
const lastLoggedAt = new Map<string, number>();

/** One line per distinct finding and interval; the counter has the totals. */
const logFinding = (finding: Record<string, unknown>) => {
  const line = JSON.stringify(finding);
  const now = Date.now();
  if (now - (lastLoggedAt.get(line) ?? -Infinity) < LOG_INTERVAL_MS) return;
  if (lastLoggedAt.size >= MAX_REMEMBERED_FINDINGS) lastLoggedAt.clear();
  lastLoggedAt.set(line, now);
  console.warn(`[login-token-audit] ${line}`);
};

/**
 * Count an accepted login token, and log the ones a stricter check would refuse. It only watches:
 * it never throws and never changes the outcome. The log names the client but not the user.
 */
export const auditLoginToken = (payload: JWTPayload, surface: LoginTokenSurface = 'unknown') => {
  try {
    const { kind, verdict } = inspectLoginToken(payload);
    recordLoginToken({ kind, surface, verdict });
    if (verdict === 'pass') return;
    logFinding({
      aud: payload.aud,
      clientId: payload.client_id,
      iss: payload.iss,
      kind,
      purpose: payload.purpose,
      surface,
      verdict,
    });
  } catch (error) {
    console.error('[login-token-audit] failed:', error);
  }
};
