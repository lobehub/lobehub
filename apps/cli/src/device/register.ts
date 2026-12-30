import os from 'node:os';

import type { DeviceIdentity } from '@lobechat/device-identity';
import { deriveDeviceId, deriveScopedFallbackId } from '@lobechat/device-identity';
import { delay } from 'es-toolkit';

import { createLambdaClient } from '../api/client';
import { cliVersion } from '../pkg';
import { isTransientNetworkError } from '../utils/error';
import { resolveDevicePlatform } from './platform';

const WORKSPACE_TOKEN_RETRY_DELAYS_MS = [250, 1000, 2500];

async function withWorkspaceTokenRetry<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const retryDelayMs = WORKSPACE_TOKEN_RETRY_DELAYS_MS[attempt];
      if (retryDelayMs === undefined || !isTransientNetworkError(error)) throw error;
      await delay(retryDelayMs);
    }
  }
}

/**
 * Resolve a stable device identity. An explicit `--device-id` wins (lets a user
 * pin a VM to a fixed identity); otherwise derive from the machine id so the
 * same machine + user maps to one device across reconnects. Returns undefined
 * when neither an explicit id nor a userId is available.
 */
export function resolveDeviceIdentity(
  userId: string | undefined,
  explicitDeviceId?: string,
): DeviceIdentity | undefined {
  if (explicitDeviceId) return { deviceId: explicitDeviceId, identitySource: 'fallback' };
  if (userId) return deriveDeviceId(userId);
  return undefined;
}

/**
 * Whether a registration was refused because the account (or workspace)
 * already has as many own devices as its plan allows.
 */
export const isOwnDeviceLimitError = (error: unknown): boolean =>
  (error as { data?: { errorData?: { code?: unknown } } } | null)?.data?.errorData?.code ===
  'OwnDeviceLimitReached';

/**
 * The line `lh connect` prints when registration stops it. A full plan also
 * says where to free a slot or upgrade: the personal device page, or the
 * workspace's device settings.
 */
export const describeRegistrationFailure = (
  error: unknown,
  serverUrl: string,
  workspaceId?: string,
): string => {
  const message = `Device registration failed: ${(error as Error).message}`;
  if (!isOwnDeviceLimitError(error)) return message;
  const where = workspaceId
    ? "the workspace's device settings"
    : `${serverUrl.replace(/\/+$/, '')}/settings/devices?connect=1`;
  return `${message}\nManage your devices or upgrade your plan at ${where}.`;
};

/**
 * Register this device in the server registry. Shared by `lh login` (so the
 * device row exists right after auth) and `lh connect` (so the row exists
 * before the WS opens). Best-effort by contract: callers should wrap this in a
 * try/catch and treat any failure as non-fatal.
 */
export async function registerDevice(
  auth: { serverUrl: string; token: string; tokenType: 'apiKey' | 'jwt' | 'serviceToken' },
  identity: DeviceIdentity,
): Promise<void> {
  const trpc = createLambdaClient(auth);
  await trpc.device.register.mutate({
    architecture: os.arch(),
    deviceId: identity.deviceId,
    hostname: os.hostname(),
    identitySource: identity.identitySource,
    ...buildDeviceInfo(),
  });
}

/**
 * Machine-reported identity fields shared by both register calls. Platform goes
 * through `resolveDevicePlatform` so an Android host (whose kernel reports
 * `linux`) is not registered as a Linux desktop.
 */
function buildDeviceInfo(): { metadata: Record<string, string>; platform: string } {
  const { metadata, platform } = resolveDevicePlatform();
  return {
    metadata: {
      cliVersion,
      node: process.versions.node,
      osRelease: os.release(),
      ...metadata,
    },
    platform,
  };
}

type Auth = { serverUrl: string; token: string; tokenType: 'apiKey' | 'jwt' | 'serviceToken' };

/**
 * Identity for a WORKSPACE device: derived from the workspaceId (namespaced) so
 * the same physical machine enrolled into a workspace is a distinct device from
 * its personal identity, and stable across reconnects.
 *
 * `fallbackSeed` (a stable per-install id, e.g. `loadOrCreateConnectionId()`)
 * keeps the derivation stable on machines where the OS machine id is
 * unreadable — enroll and restore re-derive this identity and must agree. The
 * seed is namespaced per workspace principal, never used raw.
 */
export function resolveWorkspaceDeviceIdentity(
  workspaceId: string,
  explicitDeviceId?: string,
  fallbackSeed?: string,
): DeviceIdentity {
  if (explicitDeviceId) return { deviceId: explicitDeviceId, identitySource: 'fallback' };
  return deriveDeviceId(`workspace:${workspaceId}`, {
    fallbackId: fallbackSeed
      ? deriveScopedFallbackId(fallbackSeed, `workspace:${workspaceId}`)
      : undefined,
  });
}

/**
 * Mint a workspace-device connect token (owner-only on the server). The returned
 * token carries the `workspace_id` claim the gateway routes by.
 */
export async function mintWorkspaceConnectToken(
  auth: Auth,
  workspaceId: string,
): Promise<{ token: string; workspaceId: string }> {
  const trpc = createLambdaClient(auth, workspaceId);
  return withWorkspaceTokenRetry(() => trpc.device.mintWorkspaceConnectToken.mutate());
}

/**
 * Mint the ticket for one remote exec session on a personal or workspace
 * device. In a workspace context the server answers only when the caller may
 * operate that device and holds an exec grant (if not a manager). In personal
 * context (`workspaceId` omitted), the server mints a single-device personal
 * exec token or resolves a cross-workspace direct exec when the caller is an
 * active member with valid device access.
 */
export async function mintDeviceExecToken(
  auth: Auth,
  workspaceId: string | undefined,
  deviceId: string,
): Promise<{ deviceId: string; expiresAt: string; token: string; workspaceId?: string }> {
  const trpc = createLambdaClient(auth, workspaceId);
  return withWorkspaceTokenRetry(() => trpc.device.mintDeviceExecToken.mutate({ deviceId }));
}

/** Ask the device's managers to let the caller run commands on it (see `device.requestDeviceExec`). */
export async function requestDeviceExec(
  auth: Auth,
  workspaceId: string,
  deviceId: string,
  command?: string,
): Promise<
  | { status: 'approved' }
  | {
      approver: { id: string; name: string | null } | null;
      requestId: string;
      status: 'pending';
    }
> {
  const trpc = createLambdaClient(auth, workspaceId);
  return withWorkspaceTokenRetry(() =>
    trpc.device.requestDeviceExec.mutate({ command: command?.slice(0, 4000), deviceId }),
  );
}

/** Where the caller's own exec request stands. */
export async function getDeviceExecRequest(
  auth: Auth,
  workspaceId: string,
  deviceId: string,
  requestId: string,
): Promise<{ status: 'approved' | 'expired' | 'pending' | 'rejected' | 'withdrawn' }> {
  const trpc = createLambdaClient(auth, workspaceId);
  return withWorkspaceTokenRetry(() =>
    trpc.device.getDeviceExecRequest.query({ deviceId, requestId }),
  );
}

/**
 * Register this machine as a device of the given workspace (member+).
 * `visibility: 'public'` enrolls it into the shared pool visible to every
 * member (`lh connect --workspace <id> --public`); omitted → the server
 * default (private, visible only to the enroller).
 */
export async function registerWorkspaceDevice(
  auth: Auth,
  identity: DeviceIdentity,
  workspaceId: string,
  visibility?: 'private' | 'public',
): Promise<void> {
  const trpc = createLambdaClient(auth, workspaceId);
  await trpc.device.registerWorkspaceDevice.mutate({
    architecture: os.arch(),
    deviceId: identity.deviceId,
    hostname: os.hostname(),
    identitySource: identity.identitySource,
    ...buildDeviceInfo(),
    visibility,
  });
}
