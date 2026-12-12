// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return {};
  }),
}));

const mocks = vi.hoisted(() => ({ exportTables: vi.fn() }));

vi.mock('@/database/repositories/dataExporter', () => ({
  DataExporterRepos: vi.fn(function () {
    return { export: mocks.exportTables };
  }),
}));

const { SYNC_EXPORT_RETIRED_MESSAGE, exporterRouter } = await import('../exporter');

describe('exporterRouter.exportData', () => {
  const ctx: any = { serverDB: {}, userId: 'user-1' };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('refuses the retired synchronous export without reading any data', async () => {
    // Building the whole account into one response froze the server's event
    // loop for seconds on a heavy account; old clients get a clear answer instead.
    const caller = exporterRouter.createCaller(ctx);

    await expect(caller.exportData()).rejects.toMatchObject({
      code: 'METHOD_NOT_SUPPORTED',
      message: SYNC_EXPORT_RETIRED_MESSAGE,
    });
    expect(mocks.exportTables).not.toHaveBeenCalled();
  });
});
