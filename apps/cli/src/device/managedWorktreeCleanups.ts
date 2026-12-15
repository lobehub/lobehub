import { cliClientHeaders } from '../constants/clientIdentity';

const DRAIN_PATH = 'api/device/managed/drain-worktree-cleanups';
const DRAIN_TIMEOUT_MS = 10_000;

/**
 * Ask the server to run the worktree cleanups that waited for this managed
 * device while it was offline. The managed counterpart of the lambda
 * `device.drainWorktreeCleanups`, which a managed device token cannot call:
 * the server drains the device the token names, so nothing else is sent.
 * Rejects when the server does not accept it.
 */
export const drainManagedWorktreeCleanups = async (
  serverUrl: string,
  token: string,
): Promise<void> => {
  // Relative to the server URL with a trailing slash, so a path prefix is kept.
  const response = await fetch(new URL(DRAIN_PATH, `${serverUrl}/`).href, {
    cache: 'no-store',
    headers: { ...cliClientHeaders, Authorization: `Bearer ${token}` },
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(DRAIN_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
};
