// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { fileRouter } from '.';

const mocks = vi.hoisted(() => {
  const whereResult = () =>
    Object.assign(Promise.resolve([]), {
      limit: vi.fn().mockResolvedValue([{ role: 'member' }]),
    });
  const serverDB = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        innerJoin: vi.fn(() => ({ where: vi.fn(whereResult) })),
        where: vi.fn(whereResult),
      })),
    })),
  };

  return {
    calls: [] as string[],
    deleteFiles: vi.fn(),
    deleteMany: vi.fn(),
    findOwnedStorageKeysByFileIds: vi.fn(),
    knowledgeQuery: vi.fn(),
    serverDB,
  };
});

vi.mock('@/config/db', () => ({ serverDBEnv: { REMOVE_GLOBAL_FILE: true } }));
vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: vi.fn(() => mocks.serverDB) }));
vi.mock('@/server/services/workspacePermission', () => ({
  hasWorkspaceScopedPermission: vi.fn(),
}));
vi.mock('@/database/models/file', () => ({
  FileModel: vi.fn(function () {
    return { deleteMany: mocks.deleteMany };
  }),
}));
vi.mock('@/database/models/generation', () => ({
  GenerationModel: vi.fn(function () {
    return { findOwnedStorageKeysByFileIds: mocks.findOwnedStorageKeysByFileIds };
  }),
}));
vi.mock('@/database/repositories/knowledge', () => ({
  KnowledgeRepo: vi.fn(function () {
    return { query: mocks.knowledgeQuery };
  }),
}));
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn(function () {
    return { deleteFiles: mocks.deleteFiles };
  }),
}));

describe('fileRouter.deleteKnowledgeItemsByQuery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.calls.length = 0;
    mocks.knowledgeQuery.mockResolvedValue([
      { documentId: null, fileId: 'file-1', id: 'file-1', sourceType: 'file' },
    ]);
    mocks.findOwnedStorageKeysByFileIds.mockImplementation(async () => {
      mocks.calls.push('findKeys');
      return ['image_512.webp', 'layer-0.jpg', 'layer-1.png'];
    });
    mocks.deleteMany.mockImplementation(async () => {
      mocks.calls.push('deleteRows');
      return [{ url: 'image.png' }];
    });
    mocks.deleteFiles.mockImplementation(async (keys: string[]) => {
      mocks.calls.push(`deleteFiles:${keys.join(',')}`);
    });
  });

  it('also removes the thumbnail and layers of generations made from the deleted files', async () => {
    const caller = fileRouter.createCaller({ userId: 'user-1' } as any);

    await caller.deleteKnowledgeItemsByQuery({});

    expect(mocks.findOwnedStorageKeysByFileIds).toHaveBeenCalledWith(['file-1']);
    // Keys are read before the cascade drops the generation row that holds them
    expect(mocks.calls).toEqual([
      'findKeys',
      'deleteRows',
      'deleteFiles:image_512.webp,layer-0.jpg,layer-1.png',
      'deleteFiles:image.png',
    ]);
  });
});
