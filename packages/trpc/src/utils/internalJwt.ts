import debug from 'debug';
import type { JWTVerifyOptions } from 'jose';
import { decodeJwt, decodeProtectedHeader } from 'jose';

import { authEnv } from '@/envs/auth';
import {
  isIssuedByOidcService,
  issueToken,
  isUnsupportedDeviceExecClaim,
  TOKEN_TYPES,
} from '@/libs/oidc-provider/issueToken';
import { getVerificationKeys, verifyJwt as verifyWithKeys } from '@/libs/oidc-provider/tokenKeys';
import { TokenKeysUnavailableError } from '@/libs/oidc-provider/tokenKeysError';
import { countAcceptedToken } from '@/libs/oidc-provider/tokenUsage';

const log = debug('lobe-internal-jwt');

export const {
  audience: HETERO_OPERATION_JWT_AUDIENCE,
  issuer: HETERO_OPERATION_JWT_ISSUER,
  purpose: HETERO_OPERATION_JWT_PURPOSE,
} = TOKEN_TYPES['hetero-operation'];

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
  /**
   * Only the Channel reads (`listChannels`, `readMessages`, `readMessage`, `listThreads`) of a Task
   * run. Unlike `channel:read`, it never writes: no reactions, no cards.
   */
  | 'channel:browse'
  /**
   * Only `channel.requestDecisions`: a scheduled Task's run puts a card to the person whose Task it
   * is, where the Task posts its results.
   */
  | 'channel:decide'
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

const verifyJwt = async (token: string, options: JWTVerifyOptions) =>
  verifyWithKeys(token, await getVerificationKeys(token), options);

let reused: { expiresAt: number; issuedAt: number; token: string } | undefined;

/**
 * Sign JWT for internal lambda → async calls
 * Uses JWKS private key with configurable expiration (default: 30s)
 * The JWT only proves the request is from lambda, payload is sent via LOBE_CHAT_AUTH_HEADER
 *
 * One from the OIDC service is used again during the first half of its lifetime, so that not every
 * call asks for a token first. The rest is left for the call to arrive.
 */
export const signInternalJWT = async (): Promise<string> => {
  const issue = () =>
    issueToken('lobe-internal-call', { expires: authEnv.INTERNAL_JWT_EXPIRATION });
  if (!isIssuedByOidcService()) return issue();

  if (reused && Date.now() < (reused.issuedAt + reused.expiresAt) / 2) return reused.token;
  const issuedAt = Date.now();
  const token = await issue();
  reused = { expiresAt: decodeJwt(token).exp! * 1000, issuedAt, token };
  return token;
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
  expiration = '5m',
  options?: {
    channelPostOperationId?: string;
    deviceExecOperationId?: string;
    deviceExecWorkspaceId?: string;
  },
): Promise<string> => {
  const legacyClaims = { channel_post_operation_id: options?.channelPostOperationId };
  const request = { expires: expiration, subject: userId };
  if (!options?.deviceExecOperationId)
    return issueToken('cli-sandbox', { ...request, claims: legacyClaims });

  try {
    return await issueToken('cli-sandbox', {
      ...request,
      claims: {
        ...legacyClaims,
        device_exec_operation_id: options.deviceExecOperationId,
        device_exec_workspace_id: options.deviceExecWorkspaceId ?? 'personal',
      },
    });
  } catch (error) {
    if (!isUnsupportedDeviceExecClaim(error)) throw error;
    // Retry with the existing, non-delegable sandbox credential from the same
    // issuer. This preserves ordinary Cloud execution during a rolling upgrade;
    // the device context route will refuse it and nested local lh cannot borrow
    // the device owner's credentials.
    log(
      'OIDC issuer does not yet support device run context; using non-delegable sandbox identity',
    );
    return issueToken('cli-sandbox', { ...request, claims: legacyClaims });
  }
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
}): Promise<string> =>
  issueToken('hetero-operation', {
    claims: {
      capabilities: params.capabilities,
      device_id: params.deviceId,
      model: params.model,
      operation_id: params.operationId,
      provider_id: params.providerId,
      workspace_id: params.workspaceId,
    },
    expires: params.expiresIn ?? '4h',
    subject: params.userId,
  });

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
        'channel:browse',
        'channel:decide',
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
    const claims = validateHeteroOperationClaims(payload);
    if (claims) countAcceptedToken(payload, 'agent-callback');
    return claims;
  } catch (error) {
    if (error instanceof TokenKeysUnavailableError) throw error;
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
export const signWorkspaceDeviceToken = async (workspaceId: string): Promise<string> =>
  issueToken('workspace-device-connect', {
    claims: { workspace_id: workspaceId },
    // This token is NOT revocable (the gateway verifies signature + purpose +
    // principal only), so its TTL doubles as the worst-case window for a leaked
    // token or a demoted owner's device. Keep it short — aligned with the 4h
    // operation tokens. The CLI re-mints ahead of expiry (and re-checks owner via
    // wsOwnerProcedure each time), so a long-lived connection rolls over without
    // dropping; the TTL is a security bound, not a connection-lifetime limit.
    expires: '4h',
    subject: workspaceId,
  });

/** A token with the time it expires, for callers that renew it. */
const withExpiry = (token: string) => ({
  expiresAt: new Date(decodeJwt(token).exp! * 1000).toISOString(),
  token,
});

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
}): Promise<{ expiresAt: string; token: string }> =>
  withExpiry(
    await issueToken('managed-device', {
      claims: { device_id: params.deviceId, workspace_id: params.workspaceId },
      expires: `${params.expiresIn}s`,
      subject: params.sub,
    }),
  );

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
  /**
   * Optional owner userId when routing an authorized workspace member to a
   * user-owned device's `user:<ownerId>` gateway principal.
   */
  deviceOwnerId?: string;
  /** When true, the gateway accepts this token for at most one exec session. */
  singleUse?: boolean;
  userId: string;
  workspaceId?: string;
}): Promise<{ expiresAt: string; token: string }> =>
  withExpiry(
    await issueToken('device-exec', {
      claims: {
        device_id: params.deviceId,
        ...(params.deviceOwnerId ? { device_owner_id: params.deviceOwnerId } : {}),
        ...(params.singleUse ? { single_use: true } : {}),
        workspace_id: params.workspaceId,
      },
      expires: `${DEVICE_EXEC_TOKEN_TTL_SECONDS}s`,
      subject: params.userId,
    }),
  );

/** Lifetime of a device stream token. The viewer asks for another to go on watching. */
export const DEVICE_STREAM_TOKEN_TTL_SECONDS = 5 * 60;

/**
 * Sign the ticket that lets `userId` into the device gateway connections of
 * `ownerId`, to watch or control the one device `deviceId` (the owner's
 * personal id for it). Mint it ONLY for a grant the owner gave that holds now:
 * the gateway knows no grants, it only stops the stream when the ticket runs
 * out or the server revokes `grantId`. It never outlives the grant.
 */
export const signDeviceStreamToken = async (params: {
  access: 'control' | 'view';
  deviceId: string;
  grantExpiresAt: Date;
  grantId: string;
  ownerId: string;
  userId: string;
  /** Shown to the owner while the viewer is connected. */
  viewerName?: string;
}): Promise<{ expiresAt: string; token: string }> => {
  const left = Math.floor((params.grantExpiresAt.getTime() - Date.now()) / 1000);
  return withExpiry(
    await issueToken('device-stream', {
      claims: {
        access: params.access,
        device_id: params.deviceId,
        grant_id: params.grantId,
        owner_id: params.ownerId,
        viewer_name: params.viewerName,
      },
      expires: `${Math.max(1, Math.min(left, DEVICE_STREAM_TOKEN_TTL_SECONDS))}s`,
      subject: params.userId,
    }),
  );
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
      payload.purpose !== TOKEN_TYPES['managed-device'].purpose ||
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

    countAcceptedToken(payload, 'managed-device');
    return { deviceId, expiresAt: exp * 1000, sub, workspaceId };
  } catch (error) {
    if (error instanceof TokenKeysUnavailableError) throw error;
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
  deviceId?: string;
  deviceOwnerId?: string;
  userId: string;
  workspaceId?: string;
}): Promise<string> =>
  issueToken('tunnel-access', {
    claims: {
      ...(params.deviceId ? { device_id: params.deviceId } : {}),
      ...(params.deviceOwnerId ? { device_owner_id: params.deviceOwnerId } : {}),
      workspace_id: params.workspaceId,
    },
    expires: '10m',
    subject: params.userId,
  });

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
    const { purpose } = TOKEN_TYPES['lobe-internal-call'];
    if (payload.purpose !== purpose) {
      log('JWT purpose mismatch: expected %s, got %s', purpose, payload.purpose);
      return false;
    }
    countAcceptedToken(payload, 'internal-call');

    log('Internal JWT validation successful');
    return true;
  } catch (error) {
    if (error instanceof TokenKeysUnavailableError) throw error;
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

const MCP_DEVICE_GRANT = TOKEN_TYPES['mcp-device-callback'];
const MAX_MCP_DEVICE_GRANT_MS = 15 * 60_000;

export async function signMcpDeviceGrant(grant: McpDeviceGrant, deadline: number) {
  const end = Math.min(deadline, Date.now() + MAX_MCP_DEVICE_GRANT_MS);
  return issueToken('mcp-device-callback', {
    claims: { grant: { ...grant, deadline: end } },
    expires: new Date(end),
    subject: grant.userId,
  });
}

export async function validateMcpDeviceGrant(
  token: string,
): Promise<(McpDeviceGrant & { deadline: number }) | null> {
  try {
    const { payload } = await verifyJwt(token, {
      algorithms: ['RS256'],
      audience: MCP_DEVICE_GRANT.audience,
      issuer: MCP_DEVICE_GRANT.issuer,
    });
    if (
      payload.purpose !== MCP_DEVICE_GRANT.purpose ||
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
    countAcceptedToken(payload, 'device-callback');
    return grant as unknown as McpDeviceGrant & { deadline: number };
  } catch (error) {
    if (error instanceof TokenKeysUnavailableError) throw error;
    return null;
  }
}
