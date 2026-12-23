import { randomUUID } from 'node:crypto';

import {
  DEVICE_EXEC_JWT_PURPOSE,
  MANAGED_DEVICE_JWT_PURPOSE,
  TUNNEL_ACCESS_JWT_PURPOSE,
  WORKSPACE_DEVICE_CONNECT_JWT_PURPOSE,
} from '@lobechat/types';
import debug from 'debug';
import type { JSONWebKeySet, JWK, JWK_RSA_Public, JWTVerifyOptions } from 'jose';
import {
  calculateJwkThumbprint,
  createLocalJWKSet,
  decodeJwt,
  decodeProtectedHeader,
  importJWK,
  jwtVerify,
  SignJWT,
} from 'jose';

import { authEnv } from '@/envs/auth';

const log = debug('lobe-internal-jwt');

const INTERNAL_JWT_PURPOSE = 'lobe-internal-call';
export const HETERO_OPERATION_JWT_ISSUER = 'urn:lobehub:internal';
export const HETERO_OPERATION_JWT_AUDIENCE = 'urn:lobehub:hetero-operation';
export const HETERO_OPERATION_JWT_PURPOSE = 'hetero-operation';

/**
 * `caller:act` lets the token act as its `sub` on ordinary user endpoints, for
 * the `lh` commands an agent runs during a device run. It is accepted only
 * while the operation is running and only in the operation's workspace (see
 * `authorizeHeteroCallerToken`).
 *
 * `model:relay` lets a deployment's model relay accept the token as a run's
 * credential for a model provider whose real credential stays on the server.
 * Give it only to a token minted for that purpose, never with `caller:act`, so
 * one exported from the run cannot reach anything but the relay.
 *
 * `tools:exec` lets the run search and execute its agent's LobeHub tools (the
 * server-run builtins and connectors a native run of that agent gets) through
 * the `lobehub_search` / `lobehub_exec` MCP tools, while the operation runs.
 */
export type HeteroOperationCapability =
  | 'acceptance:evidence'
  /** Post the run's own reply through `agentNotify.notify` (external agent runs). */
  | 'agent:notify'
  | 'caller:act'
  | 'channel:message'
  /**
   * Only `channel.postMessage` to the run's Agent's owner (`userId: 'owner'`): what a share
   * visitor's Channel run gets in place of `channel:message`, so it can pass word to the person
   * who made the Agent without reaching anyone else.
   */
  | 'channel:owner'
  | 'channel:post'
  | 'channel:read'
  | 'goal:manage'
  | 'hetero:finish'
  | 'hetero:ingest'
  | 'hetero:intervention:read'
  | 'model:invoke'
  | 'model:relay'
  | 'tools:exec'
  /**
   * Post a credential card in the run's own conversation (`vault.requestCredential`, a normal
   * topic's `lh vault request`). The keys reach the agent's next run there, never this token.
   */
  | 'vault:request'
  | 'work:write';

export interface HeteroOperationJwtClaims {
  aud: typeof HETERO_OPERATION_JWT_AUDIENCE;
  capabilities: HeteroOperationCapability[];
  /** `devices.deviceId` the run was dispatched to, when the token is bound to it. */
  device_id?: string;
  exp: number;
  iat: number;
  iss: typeof HETERO_OPERATION_JWT_ISSUER;
  jti: string;
  model?: string;
  operation_id: string;
  provider_id?: string;
  purpose: typeof HETERO_OPERATION_JWT_PURPOSE;
  sub: string;
  workspace_id?: string;
}

/**
 * Get RSA key pair from JWKS_KEY environment variable
 */
const isRsaSigningKey = (key: JWK): key is JWK_RSA_Public =>
  key.alg === 'RS256' &&
  key.kty === 'RSA' &&
  typeof key.e === 'string' &&
  typeof key.n === 'string';

const getKeyId = (key: JWK_RSA_Public) => key.kid ?? calculateJwkThumbprint(key);

const toPublicRsaKey = async (key: JWK_RSA_Public): Promise<JWK_RSA_Public> => ({
  alg: 'RS256',
  e: key.e,
  kid: await getKeyId(key),
  kty: 'RSA',
  n: key.n,
  ...(key.use ? { use: key.use } : {}),
});

const getJwksKeys = () => {
  const jwksString = authEnv.JWKS_KEY;

  if (!jwksString) {
    throw new Error('JWKS_KEY environment variable is not set');
  }

  const jwks = JSON.parse(jwksString) as JSONWebKeySet;
  const rsaKeys = jwks.keys.filter(isRsaSigningKey);

  if (rsaKeys.length === 0) {
    throw new Error('No RS256 RSA key found in JWKS');
  }

  return rsaKeys;
};

/**
 * Get RSA private key for signing
 */
const getSigningKey = async () => {
  const rsaKey = getJwksKeys()[0];

  return {
    key: await importJWK(rsaKey, 'RS256'),
    kid: await getKeyId(rsaKey),
  };
};

/**
 * Get RSA public key for verification
 */
const isSignatureVerificationError = (error: unknown) =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  error.code === 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED';

const verifyJwt = async (token: string, options: JWTVerifyOptions) => {
  const publicKeys = await Promise.all(getJwksKeys().map(toPublicRsaKey));

  if (decodeProtectedHeader(token).kid) {
    return jwtVerify(token, createLocalJWKSet({ keys: publicKeys }), options);
  }

  // Tokens issued before this rotation support landed did not include `kid`.
  // Try each retained key only for those in-flight tokens; newly issued tokens
  // keep the exact-key lookup above and avoid ambiguous JWKS selection.
  let signatureError: unknown;
  for (const publicKey of publicKeys) {
    try {
      return await jwtVerify(token, await importJWK(publicKey, 'RS256'), options);
    } catch (error) {
      if (!isSignatureVerificationError(error)) throw error;
      signatureError = error;
    }
  }

  throw signatureError ?? new Error('No RSA key available for JWT verification');
};

const DEFAULT_INTERNAL_JWT_EXPIRATION = '30s';
let reportedInvalidInternalJwtExpiration: string | undefined;

/**
 * `INTERNAL_JWT_EXPIRATION` is an operator-set time span that jose parses at sign time, and jose
 * only accepts `<number><unit>` (`30s`, `2m`, `1 hour`). A bare number, `ms`, quotes or a trailing
 * newline throw `Invalid time period format`, and because every lambda → async call (image /
 * music generation, file chunking, …) signs this token, one bad value failed all of them. The
 * lifetime is a tuning knob, so fall back to the default and say so instead of failing the call.
 */
const setInternalJwtExpiration = (jwt: SignJWT): SignJWT => {
  const configured = authEnv.INTERNAL_JWT_EXPIRATION?.trim();

  if (configured) {
    try {
      return jwt.setExpirationTime(configured);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;

      if (reportedInvalidInternalJwtExpiration !== configured) {
        reportedInvalidInternalJwtExpiration = configured;
        console.error(
          `[internalJwt] INTERNAL_JWT_EXPIRATION=${JSON.stringify(configured)} is not a time span ` +
            `jose can parse (e.g. "30s", "2m", "1 hour"); using "${DEFAULT_INTERNAL_JWT_EXPIRATION}".`,
        );
      }
    }
  }

  return jwt.setExpirationTime(DEFAULT_INTERNAL_JWT_EXPIRATION);
};

/**
 * Sign JWT for internal lambda → async calls
 * Uses JWKS private key with configurable expiration (default: 30s)
 * The JWT only proves the request is from lambda, payload is sent via LOBE_CHAT_AUTH_HEADER
 */
export const signInternalJWT = async (): Promise<string> => {
  const { key, kid } = await getSigningKey();

  return setInternalJwtExpiration(
    new SignJWT({ purpose: INTERNAL_JWT_PURPOSE })
      .setProtectedHeader({ alg: 'RS256', kid })
      .setIssuedAt(),
  ).sign(key);
};

/**
 * Sign an OIDC-compatible JWT for a given user.
 * Used by server-side sandbox execution to authenticate CLI commands.
 * The token contains `sub: userId` and passes standard OIDC JWT validation
 * (its `cli-sandbox` purpose is accepted by `oidcAuth`, unlike the narrow
 * `hetero-operation` token), so the sandbox's nested `lh` calls can reach
 * user-scoped endpoints (e.g. file upload).
 *
 * Defaults to a short 5-minute expiry for one-shot command auth; long-running
 * callers (e.g. a hetero CC/Codex sandbox run that streams for hours) pass a
 * run-length `expiration` so the token doesn't lapse mid-run.
 */
export const signUserJWT = async (
  userId: string,
  expiration: string | number = '5m',
  options?: { channelPostOperationId: string },
): Promise<string> => {
  const { key, kid } = await getSigningKey();

  return new SignJWT({
    purpose: 'cli-sandbox',
    ...(options && { channel_post_operation_id: options.channelPostOperationId }),
  })
    .setProtectedHeader({ alg: 'RS256', kid })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(expiration)
    .sign(key);
};

/**
 * Sign a long-lived OIDC-compatible JWT for hetero-agent operations.
 * Claude Code / Codex tasks can run for hours; this 4-hour token prevents
 * heteroIngest / heteroFinish from returning 401 mid-execution. A token with
 * `caller:act` is refused on user endpoints as soon as its run ends, so the
 * expiry only bounds a run that never ends.
 */
export const signHeteroOperationJWT = async (params: {
  capabilities: HeteroOperationCapability[];
  /** Bind the token to the device the run is dispatched to (`device_id`). */
  deviceId?: string;
  /**
   * Token lifetime (a `jose` time span such as `'24h'`). Default `'4h'`. Only
   * for a token every use of which re-checks that its operation is running,
   * so a longer one still stops working when the run ends.
   */
  expiresIn?: string;
  model?: string;
  operationId: string;
  providerId?: string;
  userId: string;
  workspaceId?: string;
}): Promise<string> => {
  const { key, kid } = await getSigningKey();

  return new SignJWT({
    capabilities: params.capabilities,
    ...(params.deviceId ? { device_id: params.deviceId } : {}),
    ...(params.model ? { model: params.model } : {}),
    operation_id: params.operationId,
    ...(params.providerId ? { provider_id: params.providerId } : {}),
    purpose: HETERO_OPERATION_JWT_PURPOSE,
    ...(params.workspaceId ? { workspace_id: params.workspaceId } : {}),
  })
    .setProtectedHeader({ alg: 'RS256', kid })
    .setIssuer(HETERO_OPERATION_JWT_ISSUER)
    .setAudience(HETERO_OPERATION_JWT_AUDIENCE)
    .setSubject(params.userId)
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(params.expiresIn ?? '4h')
    .sign(key);
};

/** @deprecated Use the operation-bound signer. */
export const signOperationJwt = async (userId: string, operationId: string, workspaceId?: string) =>
  signHeteroOperationJWT({
    capabilities: ['hetero:ingest', 'hetero:finish', 'hetero:intervention:read'],
    operationId,
    userId,
    workspaceId,
  });

export const validateHeteroOperationClaims = (
  payload: Record<string, unknown>,
): HeteroOperationJwtClaims | null => {
  const capabilities = payload.capabilities;
  if (
    payload.iss !== HETERO_OPERATION_JWT_ISSUER ||
    payload.aud !== HETERO_OPERATION_JWT_AUDIENCE ||
    payload.purpose !== HETERO_OPERATION_JWT_PURPOSE ||
    typeof payload.sub !== 'string' ||
    typeof payload.operation_id !== 'string' ||
    typeof payload.jti !== 'string' ||
    typeof payload.iat !== 'number' ||
    typeof payload.exp !== 'number' ||
    !Array.isArray(capabilities) ||
    !capabilities.every((capability) =>
      [
        'acceptance:evidence',
        'agent:notify',
        'caller:act',
        'channel:message',
        'channel:post',
        'channel:read',
        'goal:manage',
        'model:invoke',
        'model:relay',
        'hetero:ingest',
        'hetero:finish',
        'hetero:intervention:read',
        'tools:exec',
        'vault:request',
        'work:write',
      ].includes(capability as string),
    ) ||
    (payload.device_id !== undefined && typeof payload.device_id !== 'string') ||
    (payload.model !== undefined && typeof payload.model !== 'string') ||
    (payload.provider_id !== undefined && typeof payload.provider_id !== 'string') ||
    (payload.workspace_id !== undefined && typeof payload.workspace_id !== 'string')
  ) {
    return null;
  }

  return payload as unknown as HeteroOperationJwtClaims;
};

export const validateHeteroOperationJWT = async (
  token: string,
): Promise<HeteroOperationJwtClaims | null> => {
  try {
    const { payload } = await verifyJwt(token, {
      algorithms: ['RS256'],
      audience: HETERO_OPERATION_JWT_AUDIENCE,
      issuer: HETERO_OPERATION_JWT_ISSUER,
    });
    return validateHeteroOperationClaims(payload);
  } catch (error) {
    log('Heterogeneous operation JWT validation failed: %O', error);
    return null;
  }
};

/**
 * Sign a connection token for a WORKSPACE-owned device. The device gateway reads
 * the `workspace_id` claim and routes the socket to the `workspace:<id>`
 * principal (so every workspace member can reach the device), instead of the
 * signer's personal principal. Minted ONLY after the server has verified the
 * requester is a workspace admin — the gateway trusts this signed claim.
 */
export const signWorkspaceDeviceToken = async (workspaceId: string): Promise<string> => {
  const { key, kid } = await getSigningKey();

  return (
    new SignJWT({ purpose: WORKSPACE_DEVICE_CONNECT_JWT_PURPOSE, workspace_id: workspaceId })
      .setProtectedHeader({ alg: 'RS256', kid })
      .setSubject(workspaceId)
      .setIssuedAt()
      // This token is NOT revocable (the gateway verifies signature + purpose +
      // principal only), so its TTL doubles as the worst-case window for a leaked
      // token or a demoted owner's device. Keep it short — aligned with the 4h
      // operation tokens. The CLI re-mints ahead of expiry (and re-checks owner via
      // wsOwnerProcedure each time), so a long-lived connection rolls over without
      // dropping; the TTL is a security bound, not a connection-lifetime limit.
      .setExpirationTime('4h')
      .sign(key)
  );
};

/**
 * Sign the device gateway token of a managed cloud device. The gateway accepts
 * it only for the connection whose `deviceId` equals `device_id`, and every
 * server login verifier rejects its purpose. `sub` is the owning user, or the
 * workspace for a workspace device (which also carries `workspace_id`, like
 * {@link signWorkspaceDeviceToken}).
 */
export const signManagedDeviceToken = async (params: {
  deviceId: string;
  /** Lifetime in seconds. */
  expiresIn: number;
  sub: string;
  workspaceId?: string;
}): Promise<{ expiresAt: string; token: string }> => {
  const { key, kid } = await getSigningKey();
  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + params.expiresIn;

  const token = await new SignJWT({
    device_id: params.deviceId,
    purpose: MANAGED_DEVICE_JWT_PURPOSE,
    ...(params.workspaceId ? { workspace_id: params.workspaceId } : {}),
  })
    .setProtectedHeader({ alg: 'RS256', kid })
    .setSubject(params.sub)
    .setIssuedAt(issuedAt)
    .setExpirationTime(expiresAt)
    .sign(key);

  return { expiresAt: new Date(expiresAt * 1000).toISOString(), token };
};

/** Lifetime of a device exec token: it only has to reach `POST /api/exec/open`. */
export const DEVICE_EXEC_TOKEN_TTL_SECONDS = 5 * 60;

/**
 * Sign the ticket a caller presents to the device gateway's `POST
 * /api/exec/open`. Unlike {@link signWorkspaceDeviceToken}, whose principal is
 * the whole workspace, it names the caller (`sub`) and is bound to one
 * `device_id`: the gateway opens a session only on that device. Mint it ONLY
 * after the caller passed the device's operate check (`assertDeviceOperable`),
 * since the gateway cannot tell a private device from a public one.
 */
export const signDeviceExecToken = async (params: {
  deviceId: string;
  userId: string;
  workspaceId?: string;
}): Promise<{ expiresAt: string; token: string }> => {
  const { key, kid } = await getSigningKey();
  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + DEVICE_EXEC_TOKEN_TTL_SECONDS;

  const token = await new SignJWT({
    device_id: params.deviceId,
    purpose: DEVICE_EXEC_JWT_PURPOSE,
    ...(params.workspaceId ? { workspace_id: params.workspaceId } : {}),
  })
    .setProtectedHeader({ alg: 'RS256', kid })
    .setSubject(params.userId)
    .setIssuedAt(issuedAt)
    .setExpirationTime(expiresAt)
    .sign(key);

  return { expiresAt: new Date(expiresAt * 1000).toISOString(), token };
};

/** Device-only identity. This verifier is not an alternative to OIDC user authentication. */
export interface ManagedDevicePrincipal {
  deviceId: string;
  expiresAt: number;
  sub: string;
  workspaceId?: string;
}

export const validateManagedDeviceJWT = async (
  token: string,
): Promise<ManagedDevicePrincipal | null> => {
  try {
    const { payload } = await verifyJwt(token, {
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'sub', 'purpose', 'device_id'],
    });
    const { device_id: deviceId, exp, sub, workspace_id: workspaceId } = payload;
    if (
      payload.purpose !== MANAGED_DEVICE_JWT_PURPOSE ||
      typeof exp !== 'number' ||
      !Number.isFinite(exp) ||
      typeof deviceId !== 'string' ||
      !deviceId.trim() ||
      deviceId.length > 64 ||
      typeof sub !== 'string' ||
      !sub.trim() ||
      (workspaceId !== undefined && workspaceId !== sub)
    )
      return null;

    return { deviceId, expiresAt: exp * 1000, sub, workspaceId };
  } catch {
    // JOSE/configuration errors may contain the received token or key material.
    return null;
  }
};

/**
 * Sign the one-shot token that opens a tunnel link.
 *
 * The device gateway verifies the signature and reads `sub` (plus an optional
 * `workspace_id`) to decide whether the caller owns the tunnel. The token is
 * only the *entry ticket*: the gateway immediately exchanges it for a session
 * cookie scoped to that tunnel hostname, so it is minted at click time and
 * expires quickly. A tunnel link is not a public share link — opening it from
 * elsewhere requires an authenticated LobeHub session to mint a fresh token.
 */
export const signTunnelAccessToken = async (params: {
  userId: string;
  workspaceId?: string;
}): Promise<string> => {
  const { key, kid } = await getSigningKey();

  return new SignJWT({
    purpose: TUNNEL_ACCESS_JWT_PURPOSE,
    ...(params.workspaceId ? { workspace_id: params.workspaceId } : {}),
  })
    .setProtectedHeader({ alg: 'RS256', kid })
    .setSubject(params.userId)
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(key);
};

/**
 * Long-lived operation token for an agent run dispatched to a WORKSPACE device.
 * Mirrors {@link signOperationJwt} but carries `workspace_id` so the device's
 * gateway callbacks resolve to the workspace principal.
 */
export const signWorkspaceOperationJwt = async (
  workspaceId: string,
  userId: string,
  operationId: string,
): Promise<string> =>
  signHeteroOperationJWT({
    capabilities: ['hetero:ingest', 'hetero:finish', 'hetero:intervention:read'],
    operationId,
    userId,
    workspaceId,
  });

/**
 * Validate internal JWT from lambda → async calls
 * Returns true if valid, false otherwise
 */
export const validateInternalJWT = async (token: string): Promise<boolean> => {
  try {
    log('Validating internal JWT token');

    const { payload } = await verifyJwt(token, {
      algorithms: ['RS256'],
    });

    // Verify this is an internal call token, not a user's OIDC token
    if (payload.purpose !== INTERNAL_JWT_PURPOSE) {
      log('JWT purpose mismatch: expected %s, got %s', INTERNAL_JWT_PURPOSE, payload.purpose);
      return false;
    }

    log('Internal JWT validation successful');
    return true;
  } catch (error) {
    // Logged in production (not only under DEBUG): a rejected lambda → async
    // call leaves its job unclaimed, and without the reason an expired token,
    // a key missing after rotation and a bad signature all look the same.
    console.warn('[internalJwt] rejected an internal call token:', describeRejection(token, error));
    return false;
  }
};

/** Why a token was rejected, from its public header and timing claims only. */
const describeRejection = (token: string, error: unknown) => {
  const reason = {
    code: (error as { code?: unknown } | null)?.code,
    message: error instanceof Error ? error.message : String(error),
    now: Math.floor(Date.now() / 1000),
  };
  try {
    const { exp, iat } = decodeJwt(token);
    return { ...reason, exp, iat, kid: decodeProtectedHeader(token).kid };
  } catch {
    return reason;
  }
};

/** A device callback ticket, deliberately unusable as a user/OIDC or agent-operation token. */
export interface McpDeviceGrant {
  apiName: string;
  assistantMessageId: string;
  deviceId: string;
  identifier: string;
  operationId: string;
  toolCallId: string;
  toolMessageId?: string;
  userId: string;
  workspaceId: string;
}

const MCP_DEVICE_AUDIENCE = 'urn:lobehub:mcp-device-callback';
export async function signMcpDeviceGrant(grant: McpDeviceGrant, deadline: number) {
  const { key, kid } = await getSigningKey();
  return new SignJWT({
    grant: { ...grant, deadline: Math.min(deadline, Date.now() + 15 * 60_000) },
    purpose: 'mcp-device-callback',
  })
    .setProtectedHeader({ alg: 'RS256', kid })
    .setIssuer(HETERO_OPERATION_JWT_ISSUER)
    .setAudience(MCP_DEVICE_AUDIENCE)
    .setSubject(grant.userId)
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(Math.floor(Math.min(deadline, Date.now() + 15 * 60_000) / 1000))
    .sign(key);
}

export async function validateMcpDeviceGrant(
  token: string,
): Promise<(McpDeviceGrant & { deadline: number }) | null> {
  try {
    const { payload } = await verifyJwt(token, {
      algorithms: ['RS256'],
      issuer: HETERO_OPERATION_JWT_ISSUER,
      audience: MCP_DEVICE_AUDIENCE,
    });
    if (
      payload.purpose !== 'mcp-device-callback' ||
      !payload.grant ||
      typeof payload.grant !== 'object'
    )
      return null;
    const grant = payload.grant as Record<string, unknown>;
    if (
      ![
        'assistantMessageId',
        'apiName',
        'deviceId',
        'identifier',
        'operationId',
        'toolCallId',
        'userId',
        'workspaceId',
      ].every((key) => typeof grant[key] === 'string' && grant[key]) ||
      payload.sub !== grant.userId ||
      typeof grant.deadline !== 'number' ||
      !Number.isFinite(grant.deadline) ||
      grant.deadline <= Date.now() ||
      (grant.toolMessageId !== undefined && typeof grant.toolMessageId !== 'string')
    )
      return null;
    return grant as unknown as McpDeviceGrant & { deadline: number };
  } catch {
    return null;
  }
}
