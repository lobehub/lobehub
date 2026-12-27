import { TokenService } from '@lobechat/proto/oidc';
import type { JSONWebKeySet, JWK, JWK_RSA_Public, JWTPayload, JWTVerifyOptions } from 'jose';
import {
  calculateJwkThumbprint,
  compactVerify,
  createLocalJWKSet,
  decodeJwt,
  decodeProtectedHeader,
  errors,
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

/** Keys, and which of the tokens signed with them are valid. */
interface VerificationKeys {
  accepts: (payload: JWTPayload) => boolean;
  /** Finds the key of a token by its id. */
  find: ReturnType<typeof createLocalJWKSet>;
  keys: JWK[];
}

const verificationKeys = (
  keys: JWK[],
  accepts: VerificationKeys['accepts'] = () => true,
): VerificationKeys => ({ accepts, find: createLocalJWKSet({ keys }), keys });

/** The public part of `JWKS_KEY`. Throws when the deployment has configured it wrongly. */
const getConfiguredKeys = async () => {
  try {
    const publicKeys = await Promise.all(configuredKeys().map(toPublicRsaKey));
    // A malformed key is a mistake of the deployment, not of the token.
    await Promise.all(publicKeys.map((key) => importJWK(key, 'RS256')));
    return [verificationKeys(publicKeys)];
  } catch (error) {
    throw new Error(`JWKS_KEY public key retrieval failed: ${(error as Error).message}`, {
      cause: error,
    });
  }
};

const INTERNAL_ISSUER = 'urn:lobehub:internal';
const REFRESH_MS = 10 * 60_000;
const RETRY_MS = 15_000;
/** Without any key no token can be checked, so the next attempt comes sooner. */
const FIRST_RETRY_MS = 1000;
/** Between two attempts of a server that waits for its first keys. */
const WAIT_RETRY_MS = 5000;

let served: VerificationKeys[] = [];
let loadedAt = -Infinity;
let triedAt = -Infinity;
let loading: Promise<void> | undefined;
/** Why the last attempt failed, until one succeeds. */
let failure: unknown;

const hasKey = (keys: JWK[], kid?: string) => keys.some((it) => it.kid === kid);

const loadServedKeys = async () => {
  const client = oidcServiceClient(TokenService);
  if (!client) return;
  const [internal, login] = await Promise.all([
    client.getInternalKeys({}),
    client.getLoginKeys({}),
  ]);
  const parse = (jwks: string) => (JSON.parse(jwks) as JSONWebKeySet).keys;
  const internalKeys = parse(internal.jwks);
  const issuers = login.issuers.map(({ issuer, jwks }) => ({ issuer, keys: parse(jwks) }));
  served = [
    // What signs both logins and internal tokens is the key of the deployment (`JWKS_KEY` of the
    // service), and good for every token. Some name no issuer. The service sees to it that this
    // key is always in both lists.
    verificationKeys(
      internalKeys.filter(({ kid }) => issuers.some(({ keys }) => hasKey(keys, kid))),
    ),
    // Any other key belongs to one kind of token.
    verificationKeys(
      internalKeys,
      ({ iss, purpose }) => iss === INTERNAL_ISSUER && typeof purpose === 'string',
    ),
    ...issuers.map(({ issuer, keys }) =>
      verificationKeys(keys, ({ iss, purpose }) => iss === issuer && purpose === undefined),
    ),
  ];
  loadedAt = Date.now();
};

const refreshServedKeys = () => {
  const now = Date.now();
  if (loading || now - triedAt < (served.length === 0 ? FIRST_RETRY_MS : RETRY_MS)) return;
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
};

/**
 * Resolves once this server can check tokens: it has keys of the OIDC service, or does not use one.
 * Tries until it succeeds. The keys stay, so there is nothing to wait for later.
 */
export const waitForVerificationKeys = async () => {
  if (!oidcServiceClient(TokenService)) return;
  for (;;) {
    refreshServedKeys();
    await loading;
    if (served.some(({ keys }) => keys.length > 0)) return;
    await new Promise((resolve) => setTimeout(resolve, WAIT_RETRY_MS));
  }
};

/** What a token says, before anything about it is checked. */
const peek = (token: string): { kid?: string; payload: JWTPayload } => {
  try {
    return { kid: decodeProtectedHeader(token).kid, payload: decodeJwt(token) };
  } catch {
    // `verifyJwt` says what is wrong with the token.
    return { payload: {} };
  }
};

/**
 * The keys of the OIDC service. They are kept, so tokens that are already issued work while the
 * service does not answer. The service does not start when one id names two keys, so the id is
 * enough to find a key.
 */
const getServedKeys = async (token: string) => {
  const { kid, payload } = peek(token);
  // A key that is good for something else does not count: while the service restarts with a new
  // key, one of the two answers can still be without it.
  const isKnown = () =>
    served.some(({ accepts, keys }) => (kid ? hasKey(keys, kid) && accepts(payload) : keys.length));
  if (isKnown()) {
    // Nobody waits for the refresh.
    if (Date.now() - loadedAt >= REFRESH_MS) refreshServedKeys();
    return served;
  }
  refreshServedKeys();
  await loading;
  if (failure && !isKnown()) throw new TokenKeysUnavailableError({ cause: failure });
  return served;
};

const isSignedByOneOf = async (keys: JWK[], token: string) => {
  for (const key of keys) {
    try {
      await compactVerify(token, await importJWK(key, 'RS256'));
      return true;
    } catch {
      // Another key may have signed it.
    }
  }
  return false;
};

/**
 * The keys to check a token with: those of the OIDC service in a deployment that has one, else
 * `JWKS_KEY`. A deployment that has the service sign only internal tokens needs both, as the logins
 * are its own. Throws when there are none, which is not the fault of the token.
 */
export const getVerificationKeys = async (token: string) => {
  if (authEnv.OIDC_SERVICE_URL) return getServedKeys(token);
  if (!oidcServiceClient(TokenService)) return getConfiguredKeys();

  // Without logins of its own, a server needs no key.
  const own = authEnv.JWKS_KEY ? await getConfiguredKeys() : [];
  const { kid } = peek(token);
  const ownKeys = own.flatMap(({ keys }) => keys);
  // Without an id, only the signature tells whose key it is.
  if (kid ? hasKey(ownKeys, kid) : await isSignedByOneOf(ownKeys, token)) return own;
  return [...own, ...(await getServedKeys(token))];
};

const isSignatureVerificationError = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  error.code === 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED';

/** Checks the signature and the expiry. What the claims mean is up to the caller. */
export const verifyJwt = async (
  token: string,
  verificationKeys: VerificationKeys[],
  options: JWTVerifyOptions = {},
) => {
  const checks: JWTVerifyOptions = { ...options, algorithms: ['RS256'] };
  const { kid } = decodeProtectedHeader(token);

  if (kid) {
    for (const { accepts, find, keys } of verificationKeys) {
      if (!hasKey(keys, kid)) continue;
      const verified = await jwtVerify(token, find, checks);
      if (accepts(verified.payload)) return verified;
    }
    throw new errors.JWKSNoMatchingKey();
  }

  // Tokens issued before this rotation support landed did not include `kid`.
  // Try each retained key only for those in-flight tokens; newly issued tokens
  // keep the exact-key lookup above and avoid ambiguous JWKS selection.
  let signatureError: unknown;
  for (const { accepts, keys } of verificationKeys) {
    for (const key of keys) {
      try {
        const verified = await jwtVerify(token, await importJWK(key, 'RS256'), checks);
        if (accepts(verified.payload)) return verified;
      } catch (error) {
        if (!isSignatureVerificationError(error)) throw error;
        signatureError = error;
      }
    }
  }

  throw signatureError ?? new Error('No RSA key available for JWT verification');
};
