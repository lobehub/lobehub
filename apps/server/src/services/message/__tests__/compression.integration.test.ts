// @vitest-environment node
import { MessagesEngine, withContextReplays } from '@lobechat/context-engine';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentDocumentModel } from '@/database/models/agentDocuments';
import type { MessageModel } from '@/database/models/message';
import {
  agents,
  files,
  messageGroups,
  messagePlugins,
  messages,
  messagesFiles,
  threads,
  topics,
  users,
  workspaces,
} from '@/database/schemas';
import { redisService } from '@/server/services/redis';

import { CompressionSourceRevokedError } from '../errors';
import { MessageService } from '../index';

vi.mock('@/server/services/file', () => ({
  FileService: class {
    getFullFileUrl = async (path: string) => path;
    getFileAccessUrl = async ({ url }: { url: string }) => url;
  },
}));
const db = await getTestDB();
const userId = 'compression-service-scope';
const service = new MessageService(db, userId);
beforeEach(async () => {
  await db.insert(users).values({ id: userId });
  await db.insert(topics).values({ id: 'compression-topic', userId });
  await db.insert(threads).values([
    { type: 'standalone', id: 'selected-thread', userId, topicId: 'compression-topic' },
    { type: 'standalone', id: 'other-thread', userId, topicId: 'compression-topic' },
  ]);
  await db.insert(messages).values([
    { id: 'scope-u', userId, topicId: 'compression-topic', role: 'user', content: 'question' },
    {
      id: 'scope-a',
      userId,
      topicId: 'compression-topic',
      role: 'assistant',
      content: 'PRIVATE DERIVED ANSWER',
    },
    {
      id: 'other-thread-message',
      userId,
      topicId: 'compression-topic',
      threadId: 'other-thread',
      role: 'user',
      content: 'other thread',
    },
  ]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(users).where(eq(users.id, userId));
});
it('does not hide another thread message under the requested thread summary', async () => {
  await expect(
    service.createCompressionGroup('compression-topic', ['other-thread-message'], {
      threadId: 'selected-thread',
    }),
  ).rejects.toThrow();
  const row = await db.query.messages.findFirst({ where: eq(messages.id, 'other-thread-message') });
  expect(row?.messageGroupId).toBeNull();
});
it('refuses revoked input before returning text to the compression model', async () => {
  vi.spyOn(redisService.contextReplay, 'getMany').mockResolvedValue({
    snapshots: {
      'scope-a': {
        invocationId: 'scope-a',
        sessionKey: 'openai:model:agent',
        version: 1,
        changes: [],
        sourceIds: ['document:revoked'],
      },
    },
    storeFailed: false,
  });
  await expect(
    service.createCompressionGroup('compression-topic', ['scope-u', 'scope-a']),
  ).rejects.toThrow(/source|access|revok/i);
  expect(
    await db.select().from(messageGroups).where(eq(messageGroups.topicId, 'compression-topic')),
  ).toEqual([]);
});

it('refuses a conversation with an attachment that only its owner can open', async () => {
  const memberId = 'compression-service-member';
  const workspaceId = 'compression-workspace';
  await db.insert(users).values({ id: memberId });
  try {
    await db
      .insert(workspaces)
      .values({ id: workspaceId, name: 'Team', primaryOwnerId: userId, slug: workspaceId });
    await db.insert(topics).values({ id: 'shared-topic', userId, workspaceId });
    await db.insert(messages).values({
      content: 'see the file',
      id: 'shared-u',
      role: 'user',
      topicId: 'shared-topic',
      userId,
      workspaceId,
    });
    await db.insert(files).values({
      fileType: 'text/plain',
      id: 'private-file',
      name: 'notes.txt',
      size: 1,
      url: 'notes.txt',
      userId,
      visibility: 'private',
      workspaceId,
    });
    await db
      .insert(messagesFiles)
      .values({ fileId: 'private-file', messageId: 'shared-u', userId, workspaceId });

    const compress = (caller: string) =>
      new MessageService(db, caller, workspaceId).createCompressionGroup('shared-topic', [
        'shared-u',
      ]);
    await expect(compress(memberId)).rejects.toBeInstanceOf(CompressionSourceRevokedError);
    await expect(compress(userId)).resolves.toMatchObject({ success: true });
  } finally {
    await db.delete(users).where(eq(users.id, memberId));
  }
});

it('rechecks source permissions before committing the generated summary', async () => {
  const result = await service.createCompressionGroup('compression-topic', ['scope-u', 'scope-a']);
  vi.spyOn(redisService.contextReplay, 'getMany').mockResolvedValue({
    snapshots: {
      'scope-a': {
        invocationId: 'scope-a',
        sessionKey: 'openai:model:agent',
        version: 1,
        changes: [],
        sourceIds: ['document:revoked'],
      },
    },
    storeFailed: false,
  });
  await expect(
    service.finalizeCompression(result.messageGroupId, 'derived summary', {
      agentId: 'test-agent',
      topicId: 'compression-topic',
    }),
  ).rejects.toThrow(/source|access|revok/i);
  await service.cancelCompression(result.messageGroupId, { topicId: 'compression-topic' });
  expect(
    (await db.query.messages.findFirst({ where: eq(messages.id, 'scope-a') }))?.messageGroupId,
  ).toBeNull();
});

it('restores the original messages if refreshing the new group fails', async () => {
  const query = vi
    .spyOn((service as unknown as { messageModel: MessageModel }).messageModel, 'query')
    .mockRejectedValueOnce(new Error('refresh failed'));
  await expect(
    service.createCompressionGroup('compression-topic', ['scope-u', 'scope-a']),
  ).rejects.toThrow('refresh failed');
  query.mockRestore();
  expect(
    await db.select().from(messageGroups).where(eq(messageGroups.topicId, 'compression-topic')),
  ).toEqual([]);
  expect(
    (await db.query.messages.findFirst({ where: eq(messages.id, 'scope-a') }))?.messageGroupId,
  ).toBeNull();
});

it('withholds a deleted agent document read from messagesToSummarize and unblocks compaction and re-compaction', async () => {
  await db.insert(agents).values({ id: 'doc-agent', userId });
  const agentDocumentModel = new AgentDocumentModel(db, userId);
  const createdDoc = await agentDocumentModel.create(
    'doc-agent',
    'bootstrap.md',
    'SECRET BOOTSTRAP BODY',
  );
  await db.insert(messages).values([
    {
      agentId: 'doc-agent',
      content: '',
      id: 'read-a',
      role: 'assistant',
      tools: [
        {
          apiName: 'readDocument',
          arguments: JSON.stringify({ id: createdDoc.id }),
          id: 'call_doc_1',
          identifier: 'lobe-agent-documents',
          type: 'builtin',
        },
      ],
      topicId: 'compression-topic',
      userId,
    },
    {
      agentId: 'doc-agent',
      content: 'SECRET BOOTSTRAP BODY',
      id: 'read-t',
      role: 'tool',
      topicId: 'compression-topic',
      userId,
    },
    {
      agentId: 'doc-agent',
      content: 'later follow-up',
      id: 'follow-u',
      role: 'user',
      topicId: 'compression-topic',
      userId,
    },
  ]);
  await db.insert(messagePlugins).values({
    apiName: 'readDocument',
    arguments: JSON.stringify({ id: createdDoc.id }),
    id: 'read-t',
    identifier: 'lobe-agent-documents',
    state: { content: 'SECRET BOOTSTRAP BODY', id: createdDoc.id },
    toolCallId: 'call_doc_1',
    type: 'builtin',
    userId,
  });

  // Delete the agent document before compacting the topic
  await agentDocumentModel.delete(createdDoc.id);
  vi.spyOn(redisService.contextReplay, 'getMany').mockResolvedValue({
    snapshots: {
      'read-a': {
        changes: [],
        invocationId: 'read-a',
        sessionKey: 'openai:model:doc-agent',
        sourceIds: [`document:${createdDoc.id}`, `document-read:${createdDoc.id}`],
        version: 1,
      },
    },
    storeFailed: false,
  });

  const group1 = await service.createCompressionGroup(
    'compression-topic',
    ['scope-u', 'read-a', 'read-t'],
    { agentId: 'doc-agent' },
  );
  const serialized = JSON.stringify(group1.messagesToSummarize);
  expect(serialized).not.toContain('SECRET BOOTSTRAP BODY');
  expect(serialized).toContain('<revoked_document_content>');

  const finalized1 = await service.finalizeCompression(
    group1.messageGroupId,
    'Clean summary after doc deletion',
    {
      agentId: 'doc-agent',
      topicId: 'compression-topic',
    },
  );
  expect(finalized1.success).toBe(true);

  // Subsequent chat turn over the real DB-queried compressedGroup must keep the summary instead of resetting
  const nextTurn = await new MessagesEngine({
    contextReplay: {
      actorId: 'doc-agent',
      invocationId: 'next-a',
      validateSources: async (ids) => ids.filter((id) => id === `document-read:${createdDoc.id}`),
    },
    messages: withContextReplays(finalized1.messages ?? [], {
      'read-a': {
        changes: [],
        invocationId: 'read-a',
        sessionKey: 'openai:model:doc-agent',
        sourceIds: [`document:${createdDoc.id}`, `document-read:${createdDoc.id}`],
        version: 1,
      },
    }),
    model: 'gpt-4',
    provider: 'openai',
    revokedDocumentReads: [{ documentIds: [createdDoc.id] }],
    systemRole: 'role',
  }).process();
  expect(JSON.stringify(nextTurn.messages)).toContain('Clean summary after doc deletion');
  expect(JSON.stringify(nextTurn.messages)).toContain('later follow-up');

  // A later compaction folding group1 into a newer summary must also succeed
  const group2 = await service.createCompressionGroup('compression-topic', ['follow-u'], {
    agentId: 'doc-agent',
    sourceGroupIds: [group1.messageGroupId],
  });
  await expect(
    service.finalizeCompression(group2.messageGroupId, 'Merged clean summary', {
      agentId: 'doc-agent',
      sourceGroupIds: [group1.messageGroupId],
      topicId: 'compression-topic',
    }),
  ).resolves.toMatchObject({ success: true });
});

it('still refuses re-compaction when a document read inside an existing summary group was deleted after summarizing', async () => {
  await db.insert(agents).values({ id: 'doc-agent-2', userId });
  const agentDocumentModel = new AgentDocumentModel(db, userId);
  const liveDoc = await agentDocumentModel.create('doc-agent-2', 'rules.md', 'LIVE RULES BODY');
  await db.insert(messages).values([
    {
      agentId: 'doc-agent-2',
      content: 'LIVE RULES BODY',
      id: 'live-read-t',
      role: 'tool',
      topicId: 'compression-topic',
      userId,
    },
    {
      agentId: 'doc-agent-2',
      content: 'next question',
      id: 'next-u',
      role: 'user',
      topicId: 'compression-topic',
      userId,
    },
  ]);
  await db.insert(messagePlugins).values({
    apiName: 'readDocument',
    arguments: JSON.stringify({ id: liveDoc.id }),
    id: 'live-read-t',
    identifier: 'lobe-agent-documents',
    state: { content: 'LIVE RULES BODY', id: liveDoc.id },
    toolCallId: 'call_live_1',
    type: 'builtin',
    userId,
  });

  // Compact while the document is still live (so the summary could restate LIVE RULES BODY)
  const group1 = await service.createCompressionGroup(
    'compression-topic',
    ['scope-u', 'live-read-t'],
    { agentId: 'doc-agent-2' },
  );
  await service.finalizeCompression(group1.messageGroupId, 'Summary restating LIVE RULES BODY', {
    agentId: 'doc-agent-2',
    topicId: 'compression-topic',
  });

  // Now delete the document and try to re-compact group1 into group2
  await agentDocumentModel.delete(liveDoc.id);
  await expect(
    service.createCompressionGroup('compression-topic', ['next-u'], {
      agentId: 'doc-agent-2',
      sourceGroupIds: [group1.messageGroupId],
    }),
  ).rejects.toThrow(/source|access|revok/i);
});

it('rejects finalizeCompression if a document read was deleted mid-summarization after createCompressionGroup', async () => {
  await db.insert(agents).values({ id: 'doc-agent-3', userId });
  const agentDocumentModel = new AgentDocumentModel(db, userId);
  const midDoc = await agentDocumentModel.create('doc-agent-3', 'mid.md', 'MID DOC BODY');
  await db.insert(messages).values([
    {
      agentId: 'doc-agent-3',
      content: 'MID DOC BODY',
      id: 'mid-read-t',
      role: 'tool',
      topicId: 'compression-topic',
      userId,
    },
  ]);
  await db.insert(messagePlugins).values({
    apiName: 'readDocument',
    arguments: JSON.stringify({ id: midDoc.id }),
    id: 'mid-read-t',
    identifier: 'lobe-agent-documents',
    state: { content: 'MID DOC BODY', id: midDoc.id },
    toolCallId: 'call_mid_1',
    type: 'builtin',
    userId,
  });

  const group = await service.createCompressionGroup(
    'compression-topic',
    ['scope-u', 'mid-read-t'],
    { agentId: 'doc-agent-3' },
  );
  // Summarizer already received MID DOC BODY; deleting before finalize must block committing it
  await agentDocumentModel.delete(midDoc.id);
  await expect(
    service.finalizeCompression(group.messageGroupId, 'Summary with MID DOC BODY', {
      agentId: 'doc-agent-3',
      topicId: 'compression-topic',
    }),
  ).rejects.toThrow(/source|access|revok/i);
});

it('clears inherited withheldDocumentReads when a deleted document is restored, read again, and re-compacted', async () => {
  await db.insert(agents).values({ id: 'doc-agent-4', userId });
  const agentDocumentModel = new AgentDocumentModel(db, userId);
  const doc = await agentDocumentModel.create('doc-agent-4', 'restored.md', 'RESTORED SECRET BODY');
  await db.insert(messages).values([
    {
      agentId: 'doc-agent-4',
      content: 'RESTORED SECRET BODY',
      id: 'first-read-t',
      role: 'tool',
      topicId: 'compression-topic',
      userId,
    },
    {
      agentId: 'doc-agent-4',
      content: 'RESTORED SECRET BODY',
      id: 'second-read-t',
      role: 'tool',
      topicId: 'compression-topic',
      userId,
    },
  ]);
  await db.insert(messagePlugins).values([
    {
      apiName: 'readDocument',
      arguments: JSON.stringify({ id: doc.id }),
      id: 'first-read-t',
      identifier: 'lobe-agent-documents',
      state: { content: 'RESTORED SECRET BODY', id: doc.id },
      toolCallId: 'call_restore_1',
      type: 'builtin',
      userId,
    },
    {
      apiName: 'readDocument',
      arguments: JSON.stringify({ id: doc.id }),
      id: 'second-read-t',
      identifier: 'lobe-agent-documents',
      state: { content: 'RESTORED SECRET BODY', id: doc.id },
      toolCallId: 'call_restore_2',
      type: 'builtin',
      userId,
    },
  ]);

  // 1. Delete -> compact into group1 (sanitized, carries withheldDocumentReads: [doc.id])
  await agentDocumentModel.delete(doc.id);
  const group1 = await service.createCompressionGroup(
    'compression-topic',
    ['scope-u', 'first-read-t'],
    { agentId: 'doc-agent-4' },
  );
  await service.finalizeCompression(group1.messageGroupId, 'Sanitized summary 1', {
    agentId: 'doc-agent-4',
    topicId: 'compression-topic',
  });

  // 2. Restore -> re-compact group1 together with the fresh live read (`second-read-t`)
  await agentDocumentModel.restore(doc.id);
  const group2 = await service.createCompressionGroup('compression-topic', ['second-read-t'], {
    agentId: 'doc-agent-4',
    sourceGroupIds: [group1.messageGroupId],
  });
  expect(JSON.stringify(group2.messagesToSummarize)).toContain('RESTORED SECRET BODY');
  const finalized2 = await service.finalizeCompression(
    group2.messageGroupId,
    'Summary quoting RESTORED SECRET BODY',
    {
      agentId: 'doc-agent-4',
      sourceGroupIds: [group1.messageGroupId],
      topicId: 'compression-topic',
    },
  );

  // 3. Delete again -> send a new user turn after group2
  await agentDocumentModel.delete(doc.id);
  await db.insert(messages).values({
    agentId: 'doc-agent-4',
    content: 'after second delete',
    id: 'after-second-delete-u',
    role: 'user',
    topicId: 'compression-topic',
    userId,
  });
  const nextTurn = await new MessagesEngine({
    contextReplay: {
      actorId: 'doc-agent-4',
      invocationId: 'next-after-restore',
      validateSources: async (ids) => ids.filter((id) => id === `document-read:${doc.id}`),
    },
    messages: [
      ...(finalized2.messages ?? []),
      { content: 'after second delete', id: 'after-second-delete-u', role: 'user' } as any,
    ],
    model: 'gpt-4',
    provider: 'openai',
    revokedDocumentReads: [{ documentIds: [doc.id] }],
    systemRole: 'role',
  }).process();
  expect(JSON.stringify(nextTurn.messages)).not.toContain('Summary quoting RESTORED SECRET BODY');

  await expect(
    service.createCompressionGroup('compression-topic', ['after-second-delete-u'], {
      agentId: 'doc-agent-4',
      sourceGroupIds: [group2.messageGroupId],
    }),
  ).rejects.toThrow(/source|access|revok/i);
});

it('places the summary before the newer rows a compaction keeps verbatim', async () => {
  const at = (second: number) => new Date(`2026-01-01T00:00:${String(second).padStart(2, '0')}Z`);
  await db.insert(topics).values({ id: 'kept-tail-topic', userId });
  await db.insert(messages).values([
    {
      content: 'old',
      createdAt: at(1),
      id: 'tail-u1',
      role: 'user',
      topicId: 'kept-tail-topic',
      userId,
    },
    {
      content: 'old answer',
      createdAt: at(2),
      id: 'tail-a1',
      parentId: 'tail-u1',
      role: 'assistant',
      topicId: 'kept-tail-topic',
      userId,
    },
    {
      content: 'current task',
      createdAt: at(3),
      id: 'tail-u2',
      parentId: 'tail-a1',
      role: 'user',
      topicId: 'kept-tail-topic',
      userId,
    },
    {
      content: 'src/app.ts:42',
      createdAt: at(4),
      id: 'tail-a2',
      parentId: 'tail-u2',
      role: 'assistant',
      topicId: 'kept-tail-topic',
      userId,
    },
  ]);

  const result = await service.createCompressionGroup('kept-tail-topic', ['tail-u1', 'tail-a1'], {
    topicId: 'kept-tail-topic',
  });

  expect(result.messages?.map((message) => message.id)).toEqual([
    result.messageGroupId,
    'tail-u2',
    'tail-a2',
  ]);
});

it('records the files the summarized tool calls used and merges them into the next summary', async () => {
  const at = (second: number) => new Date(`2026-01-01T00:00:${String(second).padStart(2, '0')}Z`);
  const row = (id: string, second: number, role: string, parentId?: string) => ({
    content: id,
    createdAt: at(second),
    id,
    parentId,
    role,
    topicId: 'resource-topic',
    userId,
  });
  const plugin = (id: string, apiName: string, args: object, error?: object) => ({
    apiName,
    arguments: JSON.stringify(args),
    error,
    id,
    identifier: 'lobe-local-system',
    toolCallId: `call-${id}`,
    type: 'builtin',
    userId,
  });
  await db.insert(topics).values({ id: 'resource-topic', userId });
  await db
    .insert(messages)
    .values([
      row('res-u1', 1, 'user'),
      row('res-a1', 2, 'assistant', 'res-u1'),
      row('res-t1', 3, 'tool', 'res-a1'),
      row('res-t2', 4, 'tool', 'res-a1'),
      row('res-a2', 5, 'assistant', 'res-t2'),
      row('res-t3', 6, 'tool', 'res-a2'),
    ]);
  await db
    .insert(messagePlugins)
    .values([
      plugin('res-t1', 'readFile', { path: '/repo/a.ts' }),
      plugin('res-t2', 'readFile', { path: '/repo/missing.ts' }, { message: 'ENOENT' }),
      plugin('res-t3', 'editFile', { file_path: '/repo/b.ts' }),
    ]);

  const first = await service.createCompressionGroup(
    'resource-topic',
    ['res-u1', 'res-a1', 'res-t1', 'res-t2'],
    {
      topicId: 'resource-topic',
    },
  );
  const firstNode = first.messages?.find((message) => message.id === first.messageGroupId);
  // A failed read names nothing worth re-reading.
  expect((firstNode as any)?.metadata?.resources).toEqual({ readFiles: ['/repo/a.ts'] });

  const second = await service.createCompressionGroup('resource-topic', ['res-a2', 'res-t3'], {
    sourceGroupIds: [first.messageGroupId],
    topicId: 'resource-topic',
  });
  const [stored] = await db
    .select({ metadata: messageGroups.metadata })
    .from(messageGroups)
    .where(eq(messageGroups.id, second.messageGroupId));
  expect((stored.metadata as any)?.resources).toEqual({
    modifiedFiles: ['/repo/b.ts'],
    readFiles: ['/repo/a.ts'],
  });
});
