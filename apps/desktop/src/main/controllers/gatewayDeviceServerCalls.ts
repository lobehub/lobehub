import {
  redeemOwnCredentialCommand,
  redeemOwnRunCredentials,
} from '@lobechat/device-control/run-credentials';

import { setDesktopUserAgentHeader } from '@/utils/user-agent';

/**
 * The authed server calls the gateway connection makes on this device's
 * behalf, over the desktop's own OIDC token (the device has no tRPC client).
 */

export interface ServerAuth {
  serverUrl: string;
  token: string;
}

const authedHeaders = (token: string, workspaceId?: string): Record<string, string> => {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Oidc-Auth': token,
  };
  if (workspaceId) headers['X-Workspace-Id'] = workspaceId;
  setDesktopUserAgentHeader(headers);
  return headers;
};

export interface AgentNotifyParams {
  agentId?: string;
  cancelled?: boolean;
  content: string;
  done?: boolean;
  error?: { message: string; type?: string };
  operationId?: string;
  role: string;
  topicId: string;
  /**
   * Workspace scope for the notify. When set, attaches `X-Workspace-Id` so
   * agentNotify resolves the workspace-owned topic instead of falling back
   * to personal mode (which would 404 the lookup).
   */
  workspaceId?: string;
}

/** Relay agent output or a completion signal through `agentNotify.notify`. */
export const postAgentNotify = async (
  { workspaceId, ...body }: AgentNotifyParams,
  { serverUrl, token }: ServerAuth,
): Promise<void> => {
  await fetch(`${serverUrl}/trpc/lambda/agentNotify.notify`, {
    body: JSON.stringify({ json: body }),
    headers: authedHeaders(token, workspaceId),
    method: 'POST',
  });
};

/** One approved credential command for the signed-in person on this computer. */
export const redeemCredentialCommand = (ticket: string, { serverUrl, token }: ServerAuth) => {
  const headers: Record<string, string> = {};
  setDesktopUserAgentHeader(headers);
  return redeemOwnCredentialCommand({ headers, serverUrl, ticket, token });
};

/** The saved keys the signed-in person allowed a run on this computer to use. */
export const redeemRunCredentials = (ticket: string, { serverUrl, token }: ServerAuth) => {
  const headers: Record<string, string> = {};
  setDesktopUserAgentHeader(headers);
  return redeemOwnRunCredentials({ headers, serverUrl, ticket, token });
};

/** `errorData.code` the server sends when the plan's own-device slots are all taken. */
const OWN_DEVICE_LIMIT_REACHED = 'OwnDeviceLimitReached';

/**
 * The server refused to register this machine: the account already has as many
 * own devices as its plan allows. Unlike other registration failures this one
 * must stop the connection, since the device may not be used.
 */
export class OwnDeviceLimitReachedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OwnDeviceLimitReachedError';
  }
}

/** The tRPC error of a failed call, when its body carries one. */
const readTrpcError = async (
  response: Response,
): Promise<{ code?: unknown; message?: unknown } | undefined> => {
  try {
    const body = (await response.json()) as {
      error?: { json?: { data?: { errorData?: { code?: unknown } }; message?: unknown } };
    };
    const error = body?.error?.json;
    return error && { code: error.data?.errorData?.code, message: error.message };
  } catch {
    return undefined;
  }
};

/**
 * Persist this device to the server registry via `device.register`.
 * Fire-and-forget from the connect path: a failure must not block the WS
 * connection, the device just won't appear in the offline list until the
 * next successful connect. The one exception is a full plan, which throws
 * {@link OwnDeviceLimitReachedError}.
 */
export const postDeviceRegistration = async (
  info: { deviceId: string; hostname: string; identitySource: string; platform: string },
  { serverUrl, token }: ServerAuth,
): Promise<void> => {
  const response = await fetch(`${serverUrl}/trpc/lambda/device.register`, {
    body: JSON.stringify({ json: info }),
    headers: authedHeaders(token),
    method: 'POST',
  });
  if (response.ok || response.status !== 403) return;

  const error = await readTrpcError(response);
  if (error?.code === OWN_DEVICE_LIMIT_REACHED) {
    throw new OwnDeviceLimitReachedError(
      typeof error.message === 'string' ? error.message : 'Device limit reached',
    );
  }
};

/**
 * Ask the server to run the worktree cleanups waiting on this device. It
 * calls back over the gateway (`cleanupOwnedWorktree`) after answering, so
 * this returns at once.
 */
export const requestWorktreeCleanupDrain = async (
  { deviceId, workspaceId }: { deviceId: string; workspaceId?: string },
  { serverUrl, token }: ServerAuth,
): Promise<void> => {
  const response = await fetch(`${serverUrl}/trpc/lambda/device.drainWorktreeCleanups`, {
    body: JSON.stringify({ json: { deviceId } }),
    // A share connection's cleanups live in its workspace.
    headers: authedHeaders(token, workspaceId),
    method: 'POST',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Worktree cleanup drain failed: HTTP ${response.status}`);
};

const fetchLambdaMutation = async (
  procedure: string,
  input: unknown,
  { serverUrl, token }: ServerAuth,
  workspaceId?: string,
  timeoutMs = 15_000,
): Promise<Response> => {
  const response = await fetch(`${serverUrl}/trpc/lambda/${procedure}`, {
    body: JSON.stringify({ json: input }),
    headers: authedHeaders(token, workspaceId),
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`${procedure} failed: HTTP ${response.status}`);
  return response;
};

/** Call an authed lambda mutation (`router.procedure`), in a workspace when given. */
export const postLambdaMutation = async (
  procedure: string,
  input: unknown,
  auth: ServerAuth,
  workspaceId?: string,
): Promise<void> => {
  await fetchLambdaMutation(procedure, input, auth, workspaceId);
};

/**
 * {@link postLambdaMutation}, answering with the procedure's result. Allows
 * 30s: a device-run stop waits up to 10s on the device's own confirmation.
 */
export const callLambdaMutation = async <T>(
  procedure: string,
  input: unknown,
  auth: ServerAuth,
  workspaceId?: string,
): Promise<T | undefined> => {
  const response = await fetchLambdaMutation(procedure, input, auth, workspaceId, 30_000);
  const payload = (await response.json()) as { result?: { data?: { json?: T } } };
  return payload.result?.data?.json;
};

/**
 * Mint a workspace-device connect token via `device.mintWorkspaceConnectToken`.
 */
export const mintWorkspaceConnectToken = async (
  workspaceId: string,
  { serverUrl, token }: ServerAuth,
): Promise<string | null> => {
  const res = await fetch(`${serverUrl}/trpc/lambda/device.mintWorkspaceConnectToken`, {
    // The mutation takes no input; `{json: null}` is the superjson-encoded
    // empty payload the tRPC HTTP handler expects.
    body: JSON.stringify({ json: null }),
    headers: authedHeaders(token, workspaceId),
    method: 'POST',
  });
  if (!res.ok) throw new Error(`mintWorkspaceConnectToken failed: HTTP ${res.status}`);

  const payload = (await res.json()) as { result?: { data?: { json?: { token?: unknown } } } };
  const minted = payload?.result?.data?.json?.token;
  return typeof minted === 'string' ? minted : null;
};

/**
 * Probe whether a workspace-scoped deviceId still has a registered row via
 * `device.listDevices`, and who enrolled it. Returns `undefined` on any
 * failure so callers do not clear local state off an inconclusive check.
 */
export const checkWorkspaceDeviceRegistered = async (
  workspaceId: string,
  deviceId: string,
  { serverUrl, token }: ServerAuth,
): Promise<{ enrollerUserId?: string; registered: boolean } | undefined> => {
  try {
    const res = await fetch(`${serverUrl}/trpc/lambda/device.listDevices`, {
      headers: authedHeaders(token, workspaceId),
    });
    if (!res.ok) return undefined;

    const payload = (await res.json()) as { result?: { data?: { json?: unknown } } };
    const devices = payload?.result?.data?.json;
    if (!Array.isArray(devices)) return undefined;

    const row = devices.find(
      (d: { deviceId?: unknown; registered?: unknown }) =>
        d?.deviceId === deviceId && d?.registered === true,
    ) as { enroller?: { userId?: unknown } | null } | undefined;
    if (!row) return { registered: false };

    const enrollerUserId = row.enroller?.userId;
    return typeof enrollerUserId === 'string'
      ? { enrollerUserId, registered: true }
      : { registered: true };
  } catch {
    return undefined;
  }
};

/**
 * Read the workspace ids the server has recorded as shared from this personal
 * device (`sharedWorkspaces` on the personal `device.listDevices` row).
 * Returns `undefined` on any failure so local enrollments stay intact.
 */
export const listPersonalSharedWorkspaces = async (
  personalDeviceId: string,
  { serverUrl, token }: ServerAuth,
): Promise<string[] | undefined> => {
  try {
    const res = await fetch(`${serverUrl}/trpc/lambda/device.listDevices`, {
      headers: authedHeaders(token),
    });
    if (!res.ok) return undefined;

    const payload = (await res.json()) as { result?: { data?: { json?: unknown } } };
    const devices = payload?.result?.data?.json;
    if (!Array.isArray(devices)) return undefined;

    const row = devices.find(
      (d: { deviceId?: unknown; scope?: unknown }) =>
        d?.deviceId === personalDeviceId && (d?.scope === undefined || d?.scope === 'personal'),
    ) as { sharedWorkspaces?: Array<{ workspaceId?: unknown }> } | undefined;

    if (!row || !Array.isArray(row.sharedWorkspaces)) return [];

    const workspaceIds = new Set<string>();
    for (const share of row.sharedWorkspaces) {
      if (typeof share?.workspaceId === 'string' && share.workspaceId.length > 0) {
        workspaceIds.add(share.workspaceId);
      }
    }
    return [...workspaceIds];
  } catch {
    return undefined;
  }
};
