import { TokenService } from '@lobechat/proto/oidc';
import type { JWTVerifyResult } from 'jose';

import { oidcServiceClient } from './service';

/** The code that accepted a token. */
export type TokenVerifier =
  | 'acceptance-review'
  | 'agent-callback'
  | 'connector-callback'
  | 'device-callback'
  | 'internal-call'
  | 'managed-device'
  | 'openapi'
  | 'trpc'
  | 'unknown'
  | 'webapi';

const REPORT_MS = 60_000;
/** More distinct tokens than this in a minute are not worth telling apart. */
const MAX_KINDS = 500;

interface Usage {
  audiences: string[];
  clientId: string;
  count: bigint;
  issuer: string;
  keyId: string;
  purpose: string;
  verifier: TokenVerifier;
}

const usages = new Map<string, Usage>();
let timer: ReturnType<typeof setTimeout> | undefined;

const report = async () => {
  timer = undefined;
  const batch = [...usages.values()];
  usages.clear();
  try {
    await oidcServiceClient(TokenService)?.reportTokenUsage({ usages: batch });
  } catch (error) {
    console.error('[oidc] could not report which tokens are in use:', error);
  }
};

/** A review token names the acceptance it opens, which is not what is counted. */
const generalAudience = (audience: string) =>
  audience.replace(/^(urn:lobehub:(?:acceptance|site)):.*/, '$1');

/**
 * Counts an accepted token for the OIDC service, which knows what a stricter check would refuse.
 * It only watches. Neither the token nor the account is reported.
 */
export const countAcceptedToken = (
  { payload, protectedHeader }: Pick<JWTVerifyResult, 'payload' | 'protectedHeader'>,
  verifier: TokenVerifier = 'unknown',
) => {
  try {
    if (!oidcServiceClient(TokenService)) return;
    const text = (value: unknown) => (typeof value === 'string' ? value : '');
    const usage = {
      audiences: [payload.aud ?? []].flat().map(generalAudience),
      clientId: text(payload.client_id),
      issuer: text(payload.iss),
      keyId: text(protectedHeader.kid),
      purpose: text(payload.purpose),
      verifier,
    };
    const key = JSON.stringify(usage);
    const known = usages.get(key);
    if (known) known.count += 1n;
    else if (usages.size < MAX_KINDS) usages.set(key, { ...usage, count: 1n });
    if (!timer) {
      timer = setTimeout(report, REPORT_MS);
      timer.unref?.();
    }
  } catch (error) {
    console.error('[oidc] could not count a token:', error);
  }
};
