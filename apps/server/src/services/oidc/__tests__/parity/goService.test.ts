// @vitest-environment node
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { describe, expect, it } from 'vitest';

import { startGoService } from './goService';

/** The build needs Go, which only the job with the database has. */
describe.skipIf(!process.env.OIDC_PARITY_DATABASE_URL)('startGoService', () => {
  it('does not take another service on its port for its own', async () => {
    const other = createServer((_, response) => response.end());
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const { port } = other.address() as AddressInfo;
    try {
      await expect(
        startGoService({
          APP_URL: 'https://lobehub.test',
          DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
          OIDC_INTERNAL_ADDR: `127.0.0.1:${port}`,
        }),
      ).rejects.toThrow('the Go service did not start');
    } finally {
      other.close();
    }
  }, 180_000);
});
