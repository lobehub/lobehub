import { generateKeyPairSync } from 'node:crypto';

import { jwtVerify } from 'jose';

import type * as AuthEnv from '@/envs/auth';
import type { TOKEN_TYPES } from '@/libs/oidc-provider/issueToken';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

/**
 * A server that signs the tickets itself, for
 * `vi.mock('@/envs/auth', async (original) => signsTickets(await original()))`.
 */
export const signsTickets = (actual: typeof AuthEnv) => ({
  ...actual,
  authEnv: {
    ...actual.authEnv,
    JWKS_KEY: JSON.stringify({
      keys: [{ ...privateKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'test', use: 'sig' }],
    }),
    OIDC_SERVICE_URL: undefined,
  },
});

/** What a ticket of this kind says. Rejects any other kind. */
export const readTicket = async (
  token: string,
  type: Extract<keyof typeof TOKEN_TYPES, `agent-runtime-${string}`>,
) => {
  // It reads the environment that `signsTickets` stands in for.
  const { TOKEN_TYPES } = await import('@/libs/oidc-provider/issueToken');
  const { audience, issuer, purpose } = TOKEN_TYPES[type];
  const { payload } = await jwtVerify(token, publicKey, {
    algorithms: ['RS256'],
    audience,
    issuer,
    requiredClaims: ['exp', 'iat', 'jti', 'sub'],
  });
  if (payload.purpose !== purpose) throw new Error(`The purpose is ${payload.purpose}`);
  return payload;
};
