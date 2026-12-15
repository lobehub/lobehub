import { cliClientHeaders } from '../constants/clientIdentity';

const INTERRUPT_PATH = 'api/device/managed/interrupt-run';
// The server waits up to 10s for this device to confirm the process gone.
const INTERRUPT_TIMEOUT_MS = 30_000;

export interface ManagedInterruptRunResult {
  deviceCancellationConfirmed?: boolean;
  success?: boolean;
}

/**
 * Stop a run of this managed device whose process is gone, as the Stop button
 * would. The managed counterpart of the lambda `aiAgent.interruptTask`, which a
 * managed device token cannot call: the server stops only a run it dispatched
 * to the device the token names.
 *
 * A run the server does not know as this device's (404) has nothing left to
 * stop and answers like a finished one. Rejects on any other failure, so the
 * next connection retries.
 */
export const interruptManagedRun = async (
  serverUrl: string,
  token: string,
  operationId: string,
): Promise<ManagedInterruptRunResult> => {
  // Relative to the server URL with a trailing slash, so a path prefix is kept.
  const response = await fetch(new URL(INTERRUPT_PATH, `${serverUrl}/`).href, {
    body: JSON.stringify({ operationId }),
    cache: 'no-store',
    headers: {
      ...cliClientHeaders,
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(INTERRUPT_TIMEOUT_MS),
  });
  if (response.status === 404) return { success: false };
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json()) as ManagedInterruptRunResult;
};
