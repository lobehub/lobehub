import type { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { UserMemoryEntityError } from '@/database/models/userMemory';
import { userMemoryEntityRouter } from '@/server/routers/lambda/userMemoryEntity';

const mockAddName = vi.fn();
const mockCreate = vi.fn();
const mockDelete = vi.fn();
const mockGetDetail = vi.fn();
const mockLinkEntities = vi.fn();
const mockList = vi.fn();
const mockMarkDistinct = vi.fn();
const mockMerge = vi.fn();
const mockRemoveName = vi.fn();
const mockResolveNames = vi.fn();
const mockSetState = vi.fn();
const mockSuggest = vi.fn();
const mockUnlinkEntities = vi.fn();
const mockUpdate = vi.fn();
const mockUpdateNameKind = vi.fn();
const mockVerify = vi.fn();
const mockModelCtor = vi.fn();

vi.mock('@/database/models/userMemory', () => ({
  UserMemoryEntityError: class UserMemoryEntityError extends Error {
    readonly code: string;
    constructor(code: string, message: string) {
      super(message);
      this.name = 'UserMemoryEntityError';
      this.code = code;
    }
  },
  UserMemoryEntityModel: vi.fn(function (...args: unknown[]) {
    mockModelCtor(...args);
    return {
      addName: mockAddName,
      create: mockCreate,
      delete: mockDelete,
      getDetail: mockGetDetail,
      linkEntities: mockLinkEntities,
      list: mockList,
      markDistinct: mockMarkDistinct,
      merge: mockMerge,
      removeName: mockRemoveName,
      resolveNames: mockResolveNames,
      setState: mockSetState,
      suggest: mockSuggest,
      unlinkEntities: mockUnlinkEntities,
      update: mockUpdate,
      updateNameKind: mockUpdateNameKind,
      verify: mockVerify,
    };
  }),
}));

const createCaller = (workspaceId?: string) =>
  userMemoryEntityRouter.createCaller({
    jwtPayload: { userId: 'user-1' },
    serverDB: {} as any,
    userId: 'user-1',
    workspaceId: workspaceId ?? null,
    workspaceRole: workspaceId ? 'member' : undefined,
  } as any);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('userMemoryEntityRouter', () => {
  it('passes active workspaceId into UserMemoryEntityModel and lists entities', async () => {
    mockList.mockResolvedValueOnce({ items: [], total: 0 });
    const caller = createCaller('ws_123');

    const result = await caller.list({ glossaryOnly: true, query: 'OpenSandbox' });

    expect(result).toEqual({ items: [], total: 0 });
    expect(mockModelCtor).toHaveBeenCalledWith(expect.anything(), 'user-1', 'ws_123');
    expect(mockList).toHaveBeenCalledWith({ glossaryOnly: true, query: 'OpenSandbox' });
  });

  it('forwards create, suggest, resolveNames, and merge calls', async () => {
    mockCreate.mockResolvedValueOnce({ id: 'ent_1', name: 'OpenSandbox' });
    mockSuggest.mockResolvedValueOnce([]);
    mockResolveNames.mockResolvedValueOnce([]);
    mockMerge.mockResolvedValueOnce({ id: 'ent_1', name: 'OpenSandbox' });

    const caller = createCaller('ws_123');

    await caller.create({
      glossary: { enabled: true, shortDefinition: 'Cloud sandbox' },
      name: 'OpenSandbox',
      type: 'product',
      visibility: 'public',
    });
    await caller.suggest({ glossaryOnly: true, query: 'open' });
    await caller.resolveNames({ names: ['OpenSandbox'], publicOnly: true });
    await caller.merge({ sourceEntityId: 'ent_2', targetEntityId: 'ent_1' });

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'OpenSandbox', type: 'product', visibility: 'public' }),
    );
    expect(mockSuggest).toHaveBeenCalledWith({ glossaryOnly: true, query: 'open' });
    expect(mockResolveNames).toHaveBeenCalledWith({
      names: ['OpenSandbox'],
      publicOnly: true,
    });
    expect(mockMerge).toHaveBeenCalledWith({ sourceEntityId: 'ent_2', targetEntityId: 'ent_1' });
  });

  it('maps UserMemoryEntityError codes to matching TRPCError codes', async () => {
    const caller = createCaller();

    mockUpdate.mockRejectedValueOnce(new UserMemoryEntityError('NOT_FOUND', 'Missing entity'));
    await expect(caller.update({ data: { name: 'X' }, id: 'ent_missing' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      message: 'Missing entity',
    } satisfies Partial<TRPCError>);

    mockAddName.mockRejectedValueOnce(new UserMemoryEntityError('CONFLICT', 'Already canonical'));
    await expect(caller.addName({ entityId: 'ent_1', name: 'LobeHub' })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Already canonical',
    } satisfies Partial<TRPCError>);

    mockMerge.mockRejectedValueOnce(
      new UserMemoryEntityError('INVALID_INPUT', 'Cannot merge into self'),
    );
    await expect(
      caller.merge({ sourceEntityId: 'ent_1', targetEntityId: 'ent_1' }),
    ).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Cannot merge into self',
    } satisfies Partial<TRPCError>);
  });
});
