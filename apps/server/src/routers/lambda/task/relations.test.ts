// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SILENT_TRPC_ERROR_LOG_KEY } from '@/libs/trpc/utils/errorLogger';

import { relationsRouter } from './relations';

const mocks = vi.hoisted(() => ({
  findById: vi.fn(),
  pinDocument: vi.fn(),
}));

vi.mock('@/database/models/document', () => ({
  DocumentModel: vi.fn().mockImplementation(function () {
    return { findById: mocks.findById };
  }),
}));
vi.mock('./procedures', async () => {
  const { publicProcedure } = await import('@/libs/trpc/lambda');
  return { taskProcedureWrite: publicProcedure };
});

describe('task.pinDocument', () => {
  const caller = relationsRouter.createCaller({
    serverDB: {},
    taskModel: {
      pinDocument: mocks.pinDocument,
      resolve: async (id: string) => ({ id }),
    },
    userId: 'user-1',
    workspaceId: null,
  } as never);

  beforeEach(() => {
    mocks.findById.mockReset();
    mocks.pinDocument.mockReset();
  });

  it('pins a document the caller can read', async () => {
    mocks.findById.mockResolvedValue({ id: 'docs_AbCdEfGh12345678' });

    await expect(
      caller.pinDocument({ documentId: 'docs_AbCdEfGh12345678', taskId: 'task_1' }),
    ).resolves.toMatchObject({ success: true });

    expect(mocks.findById).toHaveBeenCalledWith('docs_AbCdEfGh12345678');
    expect(mocks.pinDocument).toHaveBeenCalledWith('task_1', 'docs_AbCdEfGh12345678', 'user');
  });

  it('returns a silent NOT_FOUND without inserting when the document does not exist', async () => {
    mocks.findById.mockResolvedValue(undefined);

    const error = await caller
      .pinDocument({ documentId: '927f0c1e-1d2b-4c3a-9e8f-0a1b2c3d4e5f', taskId: 'task_1' })
      .catch((e) => e);

    expect(error).toMatchObject({ code: 'NOT_FOUND', message: expect.stringContaining('docs_') });
    expect(error.cause[SILENT_TRPC_ERROR_LOG_KEY]).toBe(true);
    expect(mocks.pinDocument).not.toHaveBeenCalled();
  });

  it('resolves a 16-char id copied without the docs_ prefix', async () => {
    mocks.findById.mockImplementation(async (id: string) =>
      id === 'docs_AbCdEfGh12345678' ? { id } : undefined,
    );

    await caller.pinDocument({ documentId: 'AbCdEfGh12345678', taskId: 'task_1' });

    expect(mocks.findById).toHaveBeenNthCalledWith(1, 'AbCdEfGh12345678');
    expect(mocks.findById).toHaveBeenNthCalledWith(2, 'docs_AbCdEfGh12345678');
    expect(mocks.pinDocument).toHaveBeenCalledWith('task_1', 'docs_AbCdEfGh12345678', 'user');
  });
});
