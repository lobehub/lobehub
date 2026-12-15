import type { DeviceControlDeps } from '@lobechat/device-control';
import { isManagedCredentialEnv } from '@lobechat/local-file-shell/managed-credential-env';
import { runCredentialCommand } from '@lobechat/local-file-shell/shell';
import { readBlobWithLimit } from '@lobechat/utils/readBlobWithLimit';
import { z } from 'zod';

import { cliClientHeaders } from '../constants/clientIdentity';

const grant = z.strictObject({
  command: z.string().min(1).max(32_768),
  cwd: z.string().min(1).max(4096).optional(),
  env: z.custom<Record<string, string>>(isManagedCredentialEnv),
  sandbox: z.boolean(),
  sandboxNetwork: z.boolean(),
});

/** The origin is fixed by managed startup. The bearer, in contrast, rotates during a session. */
export function createManagedCommandDeps(
  serverUrl: string,
  getToken: () => string,
): Required<Pick<DeviceControlDeps, 'runManagedCredentialCommand'>> {
  const origin = URL.parse(serverUrl);
  // Managed bootstrap allows loopback HTTP for development. Credential redemption never does.
  const url =
    origin?.protocol === 'https:' && !origin.username && !origin.password
      ? new URL('api/device/managed/credential-command', `${serverUrl}/`).href
      : undefined;
  let busy = false;
  return {
    runManagedCredentialCommand: async (ticket) => {
      const failure = { error: 'Managed credential command unavailable', success: false };
      // Bound total device memory, not just memory per RPC. Never queue redeemed credentials.
      if (!url || busy) return failure;
      busy = true;
      const controller = new AbortController();
      try {
        const response = await fetch(url, {
          body: JSON.stringify({ ticket }),
          cache: 'no-store',
          headers: {
            ...cliClientHeaders,
            'Authorization': `Bearer ${getToken()}`,
            'Content-Type': 'application/json',
          },
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
        });
        if (!response.ok || response.redirected) return failure;
        const blob = await readBlobWithLimit(response, 128 * 1024);
        const parsed = grant.safeParse(JSON.parse(await blob.text()));
        if (!parsed.success) return failure;
        return await runCredentialCommand(parsed.data);
      } catch {
        // Fetch/JSON/schema/spawn diagnostics may carry plaintext; never attach a cause or log.
        return failure;
      } finally {
        controller.abort();
        busy = false;
      }
    },
  };
}
