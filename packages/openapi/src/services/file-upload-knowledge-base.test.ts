import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { assertKnowledgeBaseAcceptsUpload } from './file-upload-knowledge-base';

const mocks = vi.hoisted(() => ({
  assertKnowledgeBaseBrowsable: vi.fn(),
  findById: vi.fn(),
  KnowledgeBaseModel: vi.fn(),
}));

vi.mock('@/database/models/knowledgeBase', () => ({
  KnowledgeBaseModel: mocks.KnowledgeBaseModel,
}));
vi.mock('@/server/services/knowledgeBaseAccess', () => ({
  assertKnowledgeBaseBrowsable: mocks.assertKnowledgeBaseBrowsable,
}));

const db = {} as any;
const knowledgeBase = { id: 'kb-1', userId: 'kb-owner', visibility: 'public', workspaceId: 'ws-1' };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.KnowledgeBaseModel.mockImplementation(function () {
    return { findById: mocks.findById };
  });
  mocks.findById.mockResolvedValue(knowledgeBase);
  mocks.assertKnowledgeBaseBrowsable.mockResolvedValue(undefined);
});

describe('assertKnowledgeBaseAcceptsUpload', () => {
  it('does nothing when the upload names no knowledge base', async () => {
    await expect(assertKnowledgeBaseAcceptsUpload(db, 'member-1', 'ws-1', {})).resolves.toBe(
      undefined,
    );
    expect(mocks.findById).not.toHaveBeenCalled();
  });

  it('looks the library up in the caller scope', async () => {
    await assertKnowledgeBaseAcceptsUpload(db, 'member-1', 'ws-1', { knowledgeBaseId: 'kb-1' });

    expect(mocks.KnowledgeBaseModel).toHaveBeenCalledWith(db, 'member-1', 'ws-1');
    expect(mocks.findById).toHaveBeenCalledWith('kb-1');
    expect(mocks.assertKnowledgeBaseBrowsable).toHaveBeenCalledWith(
      { serverDB: db, userId: 'member-1', workspaceId: 'ws-1' },
      'kb-1',
      { userId: 'kb-owner', visibility: 'public', workspaceId: 'ws-1' },
    );
  });

  it('refuses a library the caller cannot see', async () => {
    mocks.findById.mockResolvedValue(undefined);

    await expect(
      assertKnowledgeBaseAcceptsUpload(db, 'member-1', 'ws-1', { knowledgeBaseId: 'kb-1' }),
    ).rejects.toMatchObject({ name: 'NotFoundError' });
    expect(mocks.assertKnowledgeBaseBrowsable).not.toHaveBeenCalled();
  });

  it('refuses a library the caller cannot browse', async () => {
    mocks.assertKnowledgeBaseBrowsable.mockRejectedValue(new TRPCError({ code: 'FORBIDDEN' }));

    await expect(
      assertKnowledgeBaseAcceptsUpload(db, 'member-1', 'ws-1', { knowledgeBaseId: 'kb-1' }),
    ).rejects.toMatchObject({ name: 'AuthorizationError' });
  });

  it('lets an unexpected failure of the check through unchanged', async () => {
    const failure = new Error('connection reset');
    mocks.assertKnowledgeBaseBrowsable.mockRejectedValue(failure);

    await expect(
      assertKnowledgeBaseAcceptsUpload(db, 'member-1', 'ws-1', { knowledgeBaseId: 'kb-1' }),
    ).rejects.toBe(failure);
  });
});
