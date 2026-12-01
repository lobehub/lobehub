import { beforeEach, expect, it, vi } from 'vitest';

import type * as AgentDocumentsModule from '@/database/models/agentDocuments';

import { revokedContextSources } from './index';

const mocks = vi.hoisted(() => ({
  bindings: vi.fn(),
  canPerform: vi.fn(),
  document: vi.fn(),
  file: vi.fn(),
  fileConstructor: vi.fn(),
  resourceMeta: vi.fn(),
  topic: vi.fn(),
  memory: vi.fn(),
  topicConstructor: vi.fn(),
}));
vi.mock('@/server/services/agentDocuments', () => ({
  AgentDocumentsService: class {
    getDocumentById = mocks.document;
  },
}));
vi.mock('@/database/models/agentDocuments', async (importOriginal) => ({
  ...(await importOriginal<typeof AgentDocumentsModule>()),
  AgentDocumentModel: class {
    listBindingStatesByRefs = mocks.bindings;
  },
}));
vi.mock('@/database/models/file', () => ({
  FileModel: class {
    workspaceId?: string;
    constructor(_db: unknown, _userId: string, workspaceId?: string) {
      this.workspaceId = workspaceId;
      mocks.fileConstructor(workspaceId);
    }
    findById = (id: string, options: unknown) => mocks.file(id, options, this.workspaceId);
  },
}));
vi.mock('@/server/services/resourcePermission', () => ({
  canPerformResourceAction: mocks.canPerform,
  getResourceMeta: mocks.resourceMeta,
}));
vi.mock('@/database/models/topic', () => ({
  TopicModel: class {
    constructor(...args: unknown[]) {
      mocks.topicConstructor(...args);
    }
    findById = mocks.topic;
  },
}));
vi.mock('@/database/models/userMemory/context', () => ({
  UserMemoryContextModel: class {
    findById = mocks.memory;
  },
}));
vi.mock('@/server/routers/lambda/_helpers/conversationResourceGuard', () => ({
  assertCanViewMessageTargets: vi.fn(),
  assertCanViewTopicTargets: vi.fn(),
}));
const ctx = { db: {} as never, userId: 'owner', agentId: 'agent' };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.bindings.mockResolvedValue([
    { id: 'doc', documentId: 'docs_doc', accessSelf: 0, deletedAt: null },
  ]);
  mocks.memory.mockResolvedValue(undefined);
});
it('revokes a bound document when READ is removed without deleting its binding', async () => {
  expect(await revokedContextSources(ctx, ['document:doc'])).toEqual(['document:doc']);
});
it('checks every bound document of an agent in one query', async () => {
  mocks.bindings.mockResolvedValue([
    { id: 'b1', documentId: 'docs_1', accessSelf: 31, deletedAt: null },
    { id: 'b2', documentId: 'docs_2', accessSelf: 31, deletedAt: new Date() },
  ]);
  expect(await revokedContextSources(ctx, ['document:b1', 'document:b2', 'document:gone'])).toEqual(
    ['document:b2', 'document:gone'],
  );
  expect(mocks.bindings).toHaveBeenCalledTimes(1);
  expect(mocks.bindings).toHaveBeenCalledWith('agent', ['b1', 'b2', 'gone']);
});
it('keeps a workspace knowledge base a member may use but not browse', async () => {
  mocks.resourceMeta.mockResolvedValue({
    userId: 'owner',
    visibility: 'public',
    workspaceId: 'ws',
  });
  mocks.canPerform.mockImplementation(async ({ action }) => action === 'use');
  expect(
    await revokedContextSources({ ...ctx, userId: 'member', workspaceId: 'ws' }, [
      'knowledgeBase:kb',
    ]),
  ).toEqual([]);
});
it("keeps the caller's own personal-space file read inside a workspace", async () => {
  mocks.file.mockImplementation(async (id, _options, workspaceId) =>
    !workspaceId && id === 'file_personal' ? { id } : undefined,
  );
  expect(
    await revokedContextSources({ ...ctx, workspaceId: 'ws' }, [
      'file:file_personal',
      'file:file_other',
    ]),
  ).toEqual(['file:file_other']);
});
it('validates the exact historical memory item even while other memories remain enabled', async () => {
  expect(await revokedContextSources(ctx, ['memory:contexts:deleted'])).toEqual([
    'memory:contexts:deleted',
  ]);
  expect(mocks.memory).toHaveBeenCalledWith('deleted');
});
it('uses the trusted visitor scope for a file and its own shared topic', async () => {
  const shareVisitor = { shareId: 'share', visitorUserId: 'visitor', agentId: 'agent' } as never;
  mocks.file.mockResolvedValue({ id: 'upload' });
  mocks.topic.mockResolvedValue({ id: 'topic', senderId: 'visitor', agentId: 'agent' });
  expect(
    await revokedContextSources({ ...ctx, shareVisitor }, ['file:upload', 'topic:topic']),
  ).toEqual([]);
  expect(mocks.file).toHaveBeenCalledWith(
    'upload',
    { accessScope: { type: 'agentShare', shareId: 'share', visitorUserId: 'visitor' } },
    undefined,
  );
  expect(mocks.topicConstructor.mock.calls.at(-1)?.[4]).toEqual({ includeShareVisitor: true });
  mocks.topic.mockResolvedValue({ senderId: 'someone-else', agentId: 'agent' });
  expect(await revokedContextSources({ ...ctx, shareVisitor }, ['topic:topic'])).toEqual([
    'topic:topic',
  ]);
});
it('gives every repeat of a source the verdict of that source alone', async () => {
  mocks.file.mockImplementation(async (id) => (id === 'kept' ? { id } : undefined));
  expect(
    await revokedContextSources(ctx, [
      'file:kept',
      'file:gone',
      'file:kept',
      'tool:web',
      'file:gone',
    ]),
  ).toEqual(['file:gone', 'file:gone']);
  // Each distinct source is looked up once, however often it repeats.
  expect(mocks.file).toHaveBeenCalledTimes(2);
});
it('returns nothing for no or only allowed sources, and every repeat when all are revoked', async () => {
  expect(await revokedContextSources(ctx, [])).toEqual([]);
  mocks.file.mockResolvedValue({ id: 'any' });
  expect(await revokedContextSources(ctx, ['file:a', 'file:b', 'file:a'])).toEqual([]);
  mocks.file.mockResolvedValue(undefined);
  expect(await revokedContextSources(ctx, ['file:b', 'file:a', 'file:b'])).toEqual([
    'file:b',
    'file:a',
    'file:b',
  ]);
});
it('filters a replay with 70k repeated source ids in milliseconds', async () => {
  // Production hit 70,481 ids: a few thousand distinct sources, scattered repeats.
  const distinct = Array.from({ length: 3000 }, (_, i) => (i % 3 ? `file:f${i}` : `tool:t${i}`));
  const sourceIds = Array.from({ length: 70_481 }, (_, i) => distinct[(i * 7919) % 3000]);
  mocks.file.mockImplementation(async (id: string) =>
    Number(id.slice(1)) % 2 ? { id } : undefined,
  );
  const startedAt = performance.now();
  const revoked = await revokedContextSources(ctx, sourceIds);
  const elapsed = performance.now() - startedAt;
  expect(revoked).toEqual(
    sourceIds.filter((source) => source.startsWith('file:f') && Number(source.slice(6)) % 2 === 0),
  );
  // The old per-element Set rebuild took ~90 s at this size.
  expect(elapsed).toBeLessThan(1000);
});
