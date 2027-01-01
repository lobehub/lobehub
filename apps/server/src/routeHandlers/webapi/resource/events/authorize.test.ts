// @vitest-environment node
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const getDocumentById = vi.hoisted(() => vi.fn());
const canReadDocument = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/document', () => ({
  DocumentService: class {
    canReadDocument = canReadDocument;
    getDocumentById = getDocumentById;
  },
}));
const assertContentsNotInRestrictedKnowledgeBase = vi.hoisted(() => vi.fn());
vi.mock('@/server/services/knowledgeBaseAccess', () => ({
  assertContentsNotInRestrictedKnowledgeBase,
}));
const assertTopicCommentReadAccess = vi.hoisted(() => vi.fn());
vi.mock('@/server/routers/lambda/_helpers/topicCommentAccess', () => ({
  assertTopicCommentReadAccess,
}));

const agentExists = vi.hoisted(() => vi.fn());
const groupFind = vi.hoisted(() => vi.fn());
const taskFind = vi.hoisted(() => vi.fn());
const quotaAccountFind = vi.hoisted(() => vi.fn());
const scopes = vi.hoisted(() => [] as unknown[][]);
vi.mock('@/database/models/agent', () => ({
  AgentModel: class {
    constructor(...args: unknown[]) {
      scopes.push(args);
    }
    existsById = agentExists;
  },
}));
vi.mock('@/database/models/agentQuota', () => ({
  AgentProviderAccountModel: class {
    findById = quotaAccountFind;
  },
}));
vi.mock('@/database/models/chatGroup', () => ({
  ChatGroupModel: class {
    findById = groupFind;
  },
}));
vi.mock('@/database/models/task', () => ({
  TaskModel: class {
    findById = taskFind;
  },
}));
const canReadAcceptance = vi.hoisted(() => vi.fn());
vi.mock('@/server/routers/lambda/_helpers/acceptanceReadScope', () => ({ canReadAcceptance }));

const { canReadResource, parseStreamableRef } = await import('./authorize');

const ACCEPTANCE_ID = '0b9a4c1e-2f3d-4a5b-8c6d-7e8f9a0b1c2d';

const input = { db: {} as never, userId: 'u1', workspaceId: 'ws1' };

describe('parseStreamableRef', () => {
  it('accepts the types that have a read rule', () => {
    expect(parseStreamableRef('document', 'd1')).toEqual({ id: 'd1', type: 'document' });
    expect(parseStreamableRef('topic', 't1')).toEqual({ id: 't1', type: 'topic' });
  });

  it('refuses a missing id, an unknown type and inherited keys', () => {
    expect(parseStreamableRef('document', null)).toBeUndefined();
    expect(parseStreamableRef('generation', 'x')).toBeUndefined();
    expect(parseStreamableRef('toString', 'x')).toBeUndefined();
    expect(parseStreamableRef(null, 'x')).toBeUndefined();
  });
});

describe('canReadResource', () => {
  beforeEach(() => {
    canReadDocument.mockReset();
    getDocumentById.mockReset();
    assertContentsNotInRestrictedKnowledgeBase.mockReset().mockResolvedValue(undefined);
    assertTopicCommentReadAccess.mockReset();
  });

  it('checks a document through the workspace-scoped visibility check, never loading its body', async () => {
    canReadDocument.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(canReadResource({ id: 'docs_1', type: 'document' }, input)).resolves.toBe(true);
    expect(assertContentsNotInRestrictedKnowledgeBase).toHaveBeenCalledWith(
      { serverDB: input.db, userId: 'u1', workspaceId: 'ws1' },
      ['docs_1'],
    );
    await expect(canReadResource({ id: 'docs_2', type: 'document' }, input)).resolves.toBe(false);
    expect(assertContentsNotInRestrictedKnowledgeBase).toHaveBeenCalledTimes(1);
    expect(getDocumentById).not.toHaveBeenCalled();
  });

  it('denies a document in a restricted knowledge base and rethrows unexpected KB-guard errors', async () => {
    canReadDocument.mockResolvedValue(true);
    assertContentsNotInRestrictedKnowledgeBase.mockRejectedValueOnce(
      new TRPCError({
        code: 'FORBIDDEN',
        message: 'Only knowledge base managers can view this document',
      }),
    );
    await expect(canReadResource({ id: 'docs_restricted', type: 'document' }, input)).resolves.toBe(
      false,
    );

    assertContentsNotInRestrictedKnowledgeBase.mockRejectedValueOnce(new Error('db down'));
    await expect(
      canReadResource({ id: 'docs_restricted', type: 'document' }, input),
    ).rejects.toThrow('db down');
  });

  it('checks an acceptance by its own read rule, and refuses a missing or malformed one', async () => {
    const row = { id: ACCEPTANCE_ID, userId: 'u2' };
    const findFirst = vi.fn().mockResolvedValueOnce(row).mockResolvedValueOnce(undefined);
    const db = { query: { acceptances: { findFirst } } } as never;
    canReadAcceptance.mockResolvedValueOnce(true);

    await expect(
      canReadResource({ id: ACCEPTANCE_ID, type: 'acceptance' }, { ...input, db }),
    ).resolves.toBe(true);
    expect(canReadAcceptance).toHaveBeenCalledWith({ serverDB: db, userId: 'u1' }, row);
    await expect(
      canReadResource({ id: ACCEPTANCE_ID, type: 'acceptance' }, { ...input, db }),
    ).resolves.toBe(false);
    await expect(
      canReadResource({ id: 'not-a-uuid', type: 'acceptance' }, { ...input, db }),
    ).resolves.toBe(false);
    expect(findFirst).toHaveBeenCalledTimes(2);
  });

  it('lets edit-lock viewers hear an agent, group or task they can see in the workspace', async () => {
    agentExists.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(canReadResource({ id: 'agt_1', type: 'agent' }, input)).resolves.toBe(true);
    await expect(canReadResource({ id: 'agt_2', type: 'agent' }, input)).resolves.toBe(false);
    expect(scopes.at(-1)).toEqual([input.db, 'u1', 'ws1']);

    groupFind.mockResolvedValueOnce({ id: 'grp_1' }).mockResolvedValueOnce(undefined);
    await expect(canReadResource({ id: 'grp_1', type: 'chatGroup' }, input)).resolves.toBe(true);
    await expect(canReadResource({ id: 'grp_2', type: 'chatGroup' }, input)).resolves.toBe(false);

    taskFind.mockResolvedValueOnce({ id: 'task_1' }).mockResolvedValueOnce(null);
    await expect(canReadResource({ id: 'task_1', type: 'task' }, input)).resolves.toBe(true);
    await expect(canReadResource({ id: 'task_2', type: 'task' }, input)).resolves.toBe(false);
  });

  it('checks a quota account through the visibility-aware account model', async () => {
    quotaAccountFind.mockReset().mockResolvedValueOnce({ id: 'acc_1' }).mockResolvedValueOnce(null);

    await expect(canReadResource({ id: 'acc_1', type: 'quotaAccount' }, input)).resolves.toBe(true);
    await expect(canReadResource({ id: 'acc_2', type: 'quotaAccount' }, input)).resolves.toBe(
      false,
    );
  });

  it('treats a hidden topic as unreadable and rethrows anything else', async () => {
    assertTopicCommentReadAccess.mockRejectedValueOnce(new TRPCError({ code: 'NOT_FOUND' }));
    await expect(canReadResource({ id: 't1', type: 'topic' }, input)).resolves.toBe(false);
    assertTopicCommentReadAccess.mockRejectedValueOnce(new Error('db down'));
    await expect(canReadResource({ id: 't1', type: 'topic' }, input)).rejects.toThrow('db down');
    assertTopicCommentReadAccess.mockResolvedValueOnce(undefined);
    await expect(canReadResource({ id: 't1', type: 'topic' }, input)).resolves.toBe(true);
  });
});
