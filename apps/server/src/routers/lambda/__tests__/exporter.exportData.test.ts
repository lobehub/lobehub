// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';

import { createTRPCErrorLogger } from '@/libs/trpc/utils/errorLogger';

import { exporterRouter } from '../exporter';

describe('exporterRouter.exportData', () => {
  it('keeps the expected rejection from old clients out of the tRPC error log', async () => {
    // The shared logger only honours a silent marker on the error's cause.
    const caller = exporterRouter.createCaller({ serverDB: {}, userId: 'user-1' } as any);
    const error = await caller.exportData().catch((e) => e);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const consoleInfo = vi.spyOn(console, 'info').mockImplementation(() => {});

    try {
      createTRPCErrorLogger('lambda')({ error, path: 'exporter.exportData', type: 'mutation' });

      expect(error.code).toBe('METHOD_NOT_SUPPORTED');
      expect(consoleError).not.toHaveBeenCalled();
    } finally {
      consoleError.mockRestore();
      consoleInfo.mockRestore();
    }
  });
});
