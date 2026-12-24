import { TokenService } from '@lobechat/proto/oidc';
import type { JSONWebKeySet, JWK, JWK_RSA_Public, JWTPayload, JWTVerifyOptions } from 'jose';
import {
  calculateJwkThumbprint,
  createLocalJWKSet,
  decodeProtectedHeader,
  importJWK,
  jwtVerify,
} from 'jose';

import { authEnv } from '@/envs/auth';

import { oidcServiceClient } from './service';
import { TokenKeysUnavailableError } from './tokenKeysError';

const isRsaSigningKey = (key: JWK): key is JWK_RSA_Public =>
  key.alg === 'RS256' &&
  key.kty === 'RSA' &&
  typeof key.e === 'string' &&
  typeof key.n === 'string';

const keyId = (key: JWK_RSA_Public) => key.kid ?? calculateJwkThumbprint(key);

const toPublicRsaKey = async (key: JWK_RSA_Public): Promise<JWK_RSA_Public> => ({
  alg: 'RS256',
  e: key.e,
  kid: await keyId(key),
  kty: 'RSA',
  n: key.n,
  ...(key.use ? { use: key.use } : {}),
});

const configuredKeys = () => {
  if (!authEnv.JWKS_KEY) throw new Error('JWKS_KEY environment variable is not set');

  const { keys } = JSON.parse(authEnv.JWKS_KEY) as JSONWebKeySet;
  if (!Array.isArray(keys) || keys.length === 0)
    throw new Error('Invalid JWKS format: missing or empty keys array');

  const rsaKeys = keys.filter(isRsaSigningKey);
  if (rsaKeys.length === 0) throw new Error('No RSA key with RS256 algorithm found in JWKS');
  return rsaKeys;
};

/** The key that signs new tokens: the first one of `JWKS_KEY`. */
export const getSigningKey = async () => {
  const [key] = configuredKeys();
  return { key: await importJWK(key, 'RS256'), kid: await keyId(key) };
};

/** The public part of `JWKS_KEY`. Throws when the deployment has configured it wrongly. */
export const getVerificationKeys = async () => {
  try {
    const publicKeys = await Promise.all(configuredKeys().map(toPublicRsaKey));
    // A malformed key is a mistake of the deployment, not of the token.
    await Promise.all(publicKeys.map((key) => importJWK(key, 'RS256')));
    return publicKeys;
  } catch (error) {
    throw new Error(`JWKS_KEY public key retrieval failed: ${(error as Error).message}`, {
      cause: error,
    });
  }
};

interface IssuedKeys {
  /** The claims a token signed with these keys must have. */
  accepts: (payload: JWTPayload) => boolean;
  keys: JWK[];
}

const INTERNAL_ISSUER = 'urn:lobehub:internal';
const REFRESH_MS = 10 * 60_000;
const RETRY_MS = 15_000;

let served: IssuedKeys[] = [];
let loadedAt = -Infinity;
let triedAt = -Infinity;
let loading: Promise<void> | undefined;
/** Why the last attempt failed, until one succeeds. */
let failure: unknown;

const loadServedKeys = async () => {
  const client = oidcServiceClient(TokenService);
  if (!client) return;
  const [internal, login] = await Promise.all([
    client.getInternalKeys({}),
    client.getLoginKeys({}),
  ]);
  const parse = (jwks: string) => (JSON.parse(jwks) as JSONWebKeySet).keys;
  served = [
    {
      accepts: ({ iss, purpose }) => iss === INTERNAL_ISSUER && typeof purpose === 'string',
      keys: parse(internal.jwks),
    },
    ...login.issuers.map(({ issuer, jwks }) => ({
      accepts: ({ iss, purpose }: JWTPayload) => iss === issuer && purpose === undefined,
      keys: parse(jwks),
    })),
  ];
  loadedAt = Date.now();
};

const servedKeysFor = (kid: string) =>
  served.filter(({ keys }) => keys.some((it) => it.kid === kid));

/**
 * Keys of the OIDC service that are not in `JWKS_KEY`. Each belongs to one kind of token, so a
 * token signed with one of them is refused as any other kind. They are kept, so tokens that are
 * already issued work while the service does not answer. The service does not start when one id
 * names two keys, here or there, so the id is enough to find a key.
 */
const findServedKeys = async (kid: string) => {
  const known = servedKeysFor(kid);
  const now = Date.now();
  const due = known.length === 0 || now - loadedAt >= REFRESH_MS;
  if (due && !loading && now - triedAt >= RETRY_MS) {
    triedAt = now;
    loading = loadServedKeys()
      .then(
        () => {
          failure = undefined;
        },
        (error) => {
          failure = error;
          console.error('[oidc] could not fetch the keys of the OIDC service:', error);
        },
      )
      .finally(() => {
        loading = undefined;
      });
  }
  // A token with a known key does not wait for an unknown one, which anyone can send.
  if (due) await loading;
  const found = servedKeysFor(kid);
  if (failure && found.length === 0) throw new TokenKeysUnavailableError({ cause: failure });
  return found;
};

const isSignatureVerificationError = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  error.code === 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED';

/** Checks the signature and the expiry. What the claims mean is up to the caller. */
export const verifyJwt = async (
  token: string,
  publicKeys: JWK_RSA_Public[],
  options: JWTVerifyOptions = {},
) => {
  const checks: JWTVerifyOptions = { ...options, algorithms: ['RS256'] };
  const { kid } = decodeProtectedHeader(token);

  if (kid) {
    if (authEnv.OIDC_SERVICE_URL && !publicKeys.some((key) => key.kid === kid)) {
      for (const { accepts, keys } of await findServedKeys(kid)) {
        const verified = await jwtVerify(token, createLocalJWKSet({ keys }), checks);
        if (accepts(verified.payload)) return verified;
      }
    }
    return jwtVerify(token, createLocalJWKSet({ keys: publicKeys }), checks);
  }

  // Tokens issued before this rotation support landed did not include `kid`.
  // Try each retained key only for those in-flight tokens; newly issued tokens
  // keep the exact-key lookup above and avoid ambiguous JWKS selection.
  let signatureError: unknown;
  for (const publicKey of publicKeys) {
    try {
      return await jwtVerify(token, await importJWK(publicKey, 'RS256'), checks);
    } catch (error) {
      if (!isSignatureVerificationError(error)) throw error;
      signatureError = error;
    }
  }

  throw signatureError ?? new Error('No RSA key available for JWT verification');
};
