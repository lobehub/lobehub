import { beforeEach, expect, it, vi } from 'vitest';

import type * as AgentDocumentsModule from '@/database/models/agentDocuments';

import { revokedContextSources } from './index';

const mocks = vi.hoisted(() => ({
  canPerform: vi.fn(),
  file: vi.fn(),
  fileConstructor: vi.fn(),
  resourceMeta: vi.fn(),
  topic: vi.fn(),
  memory: vi.fn(),
  personaFindById: vi.fn(),
  personaLatest: vi.fn(),
  topicConstructor: vi.fn(),
  unreadable: vi.fn(),
}));
vi.mock('@/database/models/agentDocuments', async (importOriginal) => ({
  ...(await importOriginal<typeof AgentDocumentsModule>()),
  AgentDocumentModel: class {
    listUnreadableRefs = mocks.unreadable;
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
vi.mock('@/database/models/userMemory/persona', () => ({
  UserPersonaModel: class {
    findById = mocks.personaFindById;
    getLatestPersonaDocument = mocks.personaLatest;
  },
}));
vi.mock('@/server/routers/lambda/_helpers/conversationResourceGuard', () => ({
  assertCanViewMessageTargets: vi.fn(),
  assertCanViewTopicTargets: vi.fn(),
}));
const ctx = { db: {} as never, userId: 'owner', agentId: 'agent' };
beforeEach(() => {
  vi.clearAllMocks();
  mocks.unreadable.mockResolvedValue([]);
  mocks.memory.mockResolvedValue(undefined);
  mocks.personaFindById.mockResolvedValue(undefined);
  mocks.personaLatest.mockResolvedValue(undefined);
});
it('checks every bound document of an agent in one query', async () => {
  mocks.unreadable.mockResolvedValue(['gone']);
  expect(await revokedContextSources(ctx, ['document:b1', 'document:b2', 'document:gone'])).toEqual(
    ['document:gone'],
  );
  expect(mocks.unreadable).toHaveBeenCalledTimes(1);
  expect(mocks.unreadable).toHaveBeenCalledWith('agent', ['b1', 'b2', 'gone']);
});
it('never treats a failed document check as allowed', async () => {
  mocks.unreadable.mockRejectedValue(new Error('connection reset'));
  await expect(revokedContextSources(ctx, ['document:b1'])).rejects.toThrow('connection reset');
});
it('revokes every document when no agent is known to hold it', async () => {
  expect(await revokedContextSources({ ...ctx, agentId: undefined }, ['document:b1'])).toEqual([
    'document:b1',
  ]);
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
it('checks persona readability by persona id rather than latest content hash', async () => {
  mocks.personaFindById.mockImplementation(async (id: string) =>
    id === 'persona_live' ? { id, persona: 'updated narrative', tagline: 'v2' } : undefined,
  );
  expect(
    await revokedContextSources(ctx, [
      'memory-persona:persona_live',
      'memory-persona:persona_deleted',
      'memory-persona:',
    ]),
  ).toEqual(['memory-persona:persona_deleted', 'memory-persona:']);
  expect(mocks.personaFindById).toHaveBeenCalledWith('persona_live');
  expect(mocks.personaFindById).toHaveBeenCalledWith('persona_deleted');
  expect(mocks.personaFindById).not.toHaveBeenCalledWith('');

  const shareVisitor = {
    agentId: 'agent',
    allowReadMemory: false,
    shareId: 'share',
    visitorUserId: 'visitor',
  } as never;
  expect(
    await revokedContextSources({ ...ctx, shareVisitor }, ['memory-persona:persona_live']),
  ).toEqual(['memory-persona:persona_live']);
});
it('accepts a persona named by the hash of its text while the caller still has a persona', async () => {
  const source = `memory-persona:${'0a'.repeat(32)}`;
  const visitor = (allowReadMemory: boolean) =>
    ({ agentId: 'agent', allowReadMemory, shareId: 'share', visitorUserId: 'visitor' }) as never;

  mocks.personaLatest.mockResolvedValue({ id: 'persona_live', persona: 'updated narrative' });
  expect(await revokedContextSources(ctx, [source])).toEqual([]);
  expect(await revokedContextSources({ ...ctx, shareVisitor: visitor(true) }, [source])).toEqual(
    [],
  );
  expect(await revokedContextSources({ ...ctx, shareVisitor: visitor(false) }, [source])).toEqual([
    source,
  ]);
  // Anything else is an id, and has to be that of the persona.
  expect(await revokedContextSources(ctx, [`${source}0`])).toEqual([`${source}0`]);

  mocks.personaLatest.mockResolvedValue(undefined);
  expect(await revokedContextSources(ctx, [source])).toEqual([source]);
});
it('allows unverified memories for callers that may read memory so engine local checks govern them', async () => {
  expect(
    await revokedContextSources(ctx, ['unverified-memory:abc123', 'unverified-memory:']),
  ).toEqual(['unverified-memory:']);

  const deniedVisitor = {
    agentId: 'agent',
    allowReadMemory: false,
    shareId: 'share',
    visitorUserId: 'visitor',
  } as never;
  expect(
    await revokedContextSources({ ...ctx, shareVisitor: deniedVisitor }, [
      'unverified-memory:abc123',
    ]),
  ).toEqual(['unverified-memory:abc123']);

  const allowedVisitor = {
    agentId: 'agent',
    allowReadMemory: true,
    shareId: 'share',
    visitorUserId: 'visitor',
  } as never;
  expect(
    await revokedContextSources({ ...ctx, shareVisitor: allowedVisitor }, [
      'unverified-memory:abc123',
    ]),
  ).toEqual([]);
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
it('checks each repeated source once and stays linear for a long topic', async () => {
  mocks.file.mockImplementation(async (id: string) => (id.startsWith('f-0-') ? undefined : { id }));
  const unique = Array.from({ length: 2000 }, (_, index) => `file:f-${index % 10}-${index}`);
  const sourceIds = Array.from({ length: 20 }, () => unique).flat();
  const started = performance.now();
  const revoked = await revokedContextSources(ctx, sourceIds);
  expect(performance.now() - started).toBeLessThan(1000);
  expect(mocks.file).toHaveBeenCalledTimes(unique.length);
  expect(revoked).toEqual(sourceIds.filter((source) => source.startsWith('file:f-0-')));
});
