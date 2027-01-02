import type { HeteroSessionImportPayload } from '@lobechat/types';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { TopicModel } from '../../../models/topic';
import {
  agents,
  messagePlugins,
  messages,
  threads,
  topics,
  users,
  workspaces,
} from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { HeteroSessionImporterRepo } from '../index';

const userId = 'session-importer-user';
const agentId = 'session-importer-agent';
let serverDB: LobeChatDatabase;

const basePayload = (): HeteroSessionImportPayload => ({
  messages: [
    {
      clientId: 'cc-s1-u1',
      content: 'hello',
      createdAt: '2026-07-01T00:00:00.000Z',
      role: 'user',
    },
    {
      clientId: 'cc-s1-a1',
      content: 'running a tool',
      createdAt: '2026-07-01T00:00:01.000Z',
      metadata: { heteroMessageId: 'msg_1', heteroSessionId: 's1' },
      model: 'claude-opus-4-8',
      parentClientId: 'cc-s1-u1',
      provider: 'claude-code',
      reasoning: { content: 'thinking...' },
      role: 'assistant',
      tools: [
        {
          apiName: 'Bash',
          arguments: '{"cmd":"ls"}',
          id: 'tool_1',
          identifier: 'claude-code',
          type: 'default',
        },
      ],
      usage: { totalInputTokens: 5, totalOutputTokens: 7, totalTokens: 12 },
    },
    {
      clientId: 'cc-s1-r1',
      content: 'file list',
      createdAt: '2026-07-01T00:00:02.000Z',
      parentClientId: 'cc-s1-a1',
      plugin: {
        apiName: 'Bash',
        arguments: '{"cmd":"ls"}',
        identifier: 'claude-code',
        type: 'default',
      },
      role: 'tool',
      toolCallId: 'tool_1',
    },
  ],
  metadata: {
    heteroSessionId: 's1',
    heteroSessionIdByWorkingDirectory: { '/repo': 's1' },
    importedFrom: 'claude-code-local',
  },
  sessionId: 's1',
  source: 'claude-code',
  // the parser stamps this from the transcript's last raw record; it is later
  // than the merged tail message's createdAt on purpose
  sourceEndAt: '2026-07-01T00:00:02.000Z',
  title: 'Session One',
  topicClientId: 'claude-code-session-s1',
});

describe('HeteroSessionImporterRepo.importSessions', () => {
  beforeEach(async () => {
    serverDB = await getTestDB();
    await serverDB.delete(users);
    await serverDB.transaction(async (tx) => {
      await tx.insert(users).values([{ id: userId }]);
      await tx.insert(agents).values({ id: agentId, title: 'Test Agent', userId });
    });
  });

  afterEach(async () => {
    await serverDB.delete(users);
  });

  it('imports a session as topic + messages + plugin rows with clientIds', async () => {
    const repo = new HeteroSessionImporterRepo(serverDB, userId);
    const [result] = await repo.importSessions({ agentId, sessions: [basePayload()] });

    expect(result.created).toBe(true);
    expect(result.insertedMessages).toBe(3);
    expect(result.skippedMessages).toBe(0);

    const [topic] = await serverDB.select().from(topics).where(eq(topics.id, result.topicId));
    expect(topic.clientId).toBe('claude-code-session-s1');
    expect(topic.title).toBe('Session One');
    expect((topic.metadata as any).heteroSessionId).toBe('s1');

    const rows = await serverDB
      .select()
      .from(messages)
      .where(eq(messages.topicId, result.topicId))
      .orderBy(messages.createdAt);
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => r.role)).toEqual(['user', 'assistant', 'tool']);
    expect(rows[1].parentId).toBe(rows[0].id);
    expect(rows[2].parentId).toBe(rows[1].id);
    expect(rows[1].usage).toEqual({ totalInputTokens: 5, totalOutputTokens: 7, totalTokens: 12 });
    expect(rows[1].tools).toHaveLength(1);
    expect(rows.map((r) => r.clientId)).toEqual(['cc-s1-u1', 'cc-s1-a1', 'cc-s1-r1']);

    const [pluginRow] = await serverDB
      .select()
      .from(messagePlugins)
      .where(eq(messagePlugins.id, rows[2].id));
    expect(pluginRow.toolCallId).toBe('tool_1');
    expect(pluginRow.apiName).toBe('Bash');
  });

  it('pins the agent heterogeneous runtime type onto the created topic', async () => {
    const heteroAgentId = 'session-importer-hetero-agent';
    await serverDB.insert(agents).values({
      agencyConfig: { heterogeneousProvider: { command: 'codex', type: 'codex' } },
      id: heteroAgentId,
      title: 'Codex Agent',
      userId,
    });

    const repo = new HeteroSessionImporterRepo(serverDB, userId);
    const [result] = await repo.importSessions({
      agentId: heteroAgentId,
      sessions: [basePayload()],
    });

    const [topic] = await serverDB.select().from(topics).where(eq(topics.id, result.topicId));
    // an imported CLI session has no pinned model, but the runtime must be
    // attributable — a NULL provider reads as "not a hetero session"
    expect(topic.provider).toBe('codex');
    expect(topic.model).toBeNull();
  });

  it('leaves the topic provider unset when the agent is not heterogeneous', async () => {
    const repo = new HeteroSessionImporterRepo(serverDB, userId);
    const [result] = await repo.importSessions({ agentId, sessions: [basePayload()] });

    const [topic] = await serverDB.select().from(topics).where(eq(topics.id, result.topicId));
    expect(topic.provider).toBeNull();
  });

  it('is idempotent: re-importing the same payload inserts nothing', async () => {
    const repo = new HeteroSessionImporterRepo(serverDB, userId);
    await repo.importSessions({ agentId, sessions: [basePayload()] });
    const [second] = await repo.importSessions({ agentId, sessions: [basePayload()] });

    expect(second.created).toBe(false);
    expect(second.insertedMessages).toBe(0);
    expect(second.skippedMessages).toBe(3);

    const rows = await serverDB
      .select()
      .from(messages)
      .where(and(eq(messages.userId, userId)));
    expect(rows).toHaveLength(3);
  });

  it('treats a trashed imported message as an existing client identity on re-import', async () => {
    const repo = new HeteroSessionImporterRepo(serverDB, userId);
    await repo.importSessions({ agentId, sessions: [basePayload()] });
    await serverDB
      .update(messages)
      .set({ deletedAt: new Date('2026-09-10T00:00:00Z'), isDeleted: true })
      .where(eq(messages.clientId, 'cc-s1-a1'));

    const [second] = await repo.importSessions({ agentId, sessions: [basePayload()] });

    expect(second.insertedMessages).toBe(0);
    expect(second.skippedMessages).toBe(3);
    const rows = await serverDB
      .select({ id: messages.id })
      .from(messages)
      .where(eq(messages.clientId, 'cc-s1-a1'));
    expect(rows).toHaveLength(1);
  });

  it('skips incremental syncs while the imported topic is trashed', async () => {
    const repo = new HeteroSessionImporterRepo(serverDB, userId);
    const [first] = await repo.importSessions({ agentId, sessions: [basePayload()] });
    await serverDB
      .update(topics)
      .set({ deletedAt: new Date('2026-09-10T00:00:00Z'), isDeleted: true })
      .where(eq(topics.id, first.topicId));

    const grown = basePayload();
    grown.workingDirectory = '/repo/after-trash';
    grown.messages.push({
      clientId: 'cc-s1-a2',
      content: 'must not be imported while trashed',
      createdAt: '2026-07-01T00:00:03.000Z',
      parentClientId: 'cc-s1-r1',
      provider: 'claude-code',
      role: 'assistant',
    });

    const [skipped] = await repo.importSessions({ agentId, sessions: [grown] });
    expect(skipped).toMatchObject({
      insertedMessages: 0,
      skippedReason: 'trashed',
      topicId: first.topicId,
    });

    const [topic] = await serverDB.select().from(topics).where(eq(topics.id, first.topicId));
    expect(topic.metadata).not.toMatchObject({ workingDirectory: '/repo/after-trash' });
    const rows = await serverDB.select().from(messages).where(eq(messages.topicId, first.topicId));
    expect(rows).toHaveLength(3);
  });

  it('imports incrementally: a grown transcript only inserts the new tail', async () => {
    const repo = new HeteroSessionImporterRepo(serverDB, userId);
    const [first] = await repo.importSessions({ agentId, sessions: [basePayload()] });

    const grown = basePayload();
    grown.messages.push({
      clientId: 'cc-s1-a2',
      content: 'follow-up answer',
      createdAt: '2026-07-01T00:00:03.000Z',
      parentClientId: 'cc-s1-r1',
      provider: 'claude-code',
      role: 'assistant',
    });
    const [second] = await repo.importSessions({ agentId, sessions: [grown] });

    expect(second.created).toBe(false);
    expect(second.topicId).toBe(first.topicId);
    expect(second.insertedMessages).toBe(1);
    expect(second.skippedMessages).toBe(3);

    const rows = await serverDB
      .select()
      .from(messages)
      .where(eq(messages.topicId, first.topicId))
      .orderBy(messages.createdAt);
    expect(rows).toHaveLength(4);
    // new tail's parentId resolves to the PRE-EXISTING tool message row
    expect(rows[3].parentId).toBe(rows[2].id);
  });

  it('imports subagent transcripts as threads under the session topic', async () => {
    const payload = basePayload();
    payload.threads = [
      {
        clientId: 'cc-s1-agent-x',
        messages: [
          {
            clientId: 'cc-s1-agent-x-u1',
            content: 'subagent prompt',
            role: 'user',
          },
          {
            clientId: 'cc-s1-agent-x-a1',
            content: 'subagent answer',
            parentClientId: 'cc-s1-agent-x-u1',
            provider: 'claude-code',
            role: 'assistant',
          },
        ],
        sourceMessageClientId: 'cc-s1-r1',
        title: 'Explore something',
        type: 'standalone',
      },
    ];

    const repo = new HeteroSessionImporterRepo(serverDB, userId);
    const [result] = await repo.importSessions({ agentId, sessions: [payload] });

    expect(result.insertedThreads).toBe(1);
    expect(result.insertedMessages).toBe(5);

    const [threadRow] = await serverDB
      .select()
      .from(threads)
      .where(eq(threads.topicId, result.topicId));
    expect(threadRow.clientId).toBe('cc-s1-agent-x');
    expect(threadRow.type).toBe('standalone');

    const threadMessages = await serverDB
      .select()
      .from(messages)
      .where(eq(messages.threadId, threadRow.id))
      .orderBy(messages.createdAt);
    expect(threadMessages).toHaveLength(2);
    // thread hangs on the main-chain tool message
    const [sourceRow] = await serverDB
      .select()
      .from(messages)
      .where(eq(messages.clientId, 'cc-s1-r1'));
    expect(threadRow.sourceMessageId).toBe(sourceRow.id);

    // re-import: thread and its messages are skipped
    const [second] = await repo.importSessions({ agentId, sessions: [payload] });
    expect(second.insertedThreads).toBe(0);
    expect(second.insertedMessages).toBe(0);
  });

  it('keeps message order when the source repeats identical timestamps', async () => {
    // Codex rewrites resumed history with identical timestamps; the UI sorts by
    // createdAt, so the importer must keep timestamps strictly increasing
    const payload = basePayload();
    const sameTs = '2026-07-01T00:00:00.000Z';
    for (const m of payload.messages) m.createdAt = sameTs;

    const repo = new HeteroSessionImporterRepo(serverDB, userId);
    const [result] = await repo.importSessions({ agentId, sessions: [payload] });

    const rows = await serverDB
      .select()
      .from(messages)
      .where(eq(messages.topicId, result.topicId))
      .orderBy(messages.createdAt);
    expect(rows.map((r) => r.clientId)).toEqual(['cc-s1-u1', 'cc-s1-a1', 'cc-s1-r1']);
    expect(rows[1].createdAt.getTime()).toBeGreaterThan(rows[0].createdAt.getTime());
    expect(rows[2].createdAt.getTime()).toBeGreaterThan(rows[1].createdAt.getTime());
  });

  it('records the source-transcript end timestamp for syncable detection', async () => {
    const repo = new HeteroSessionImporterRepo(serverDB, userId);
    const [first] = await repo.importSessions({ agentId, sessions: [basePayload()] });

    let [topic] = await serverDB.select().from(topics).where(eq(topics.id, first.topicId));
    expect((topic.metadata as any).heteroSourceEndAt).toBe('2026-07-01T00:00:02.000Z');

    // incremental import with a newer tail advances the fingerprint — a grown
    // transcript re-parses to a later last-record timestamp
    const grown = basePayload();
    grown.sourceEndAt = '2026-07-02T00:00:00.000Z';
    grown.messages.push({
      clientId: 'cc-s1-a2',
      content: 'later',
      createdAt: '2026-07-02T00:00:00.000Z',
      parentClientId: 'cc-s1-r1',
      role: 'assistant',
    });
    await repo.importSessions({ agentId, sessions: [grown] });

    [topic] = await serverDB.select().from(topics).where(eq(topics.id, first.topicId));
    expect((topic.metadata as any).heteroSourceEndAt).toBe('2026-07-02T00:00:00.000Z');
  });

  it('persists the transcript workingDirectory on create and on incremental update', async () => {
    const repo = new HeteroSessionImporterRepo(serverDB, userId);
    const payload = { ...basePayload(), workingDirectory: '/repo' };
    const [first] = await repo.importSessions({ agentId, sessions: [payload] });

    const [created] = await serverDB.select().from(topics).where(eq(topics.id, first.topicId));
    expect((created.metadata as any).workingDirectory).toBe('/repo');

    // the session later moves cwd (e.g. worktree) — re-import refreshes the binding
    await repo.importSessions({
      agentId,
      sessions: [{ ...basePayload(), workingDirectory: '/repo/worktree' }],
    });
    const [updated] = await serverDB.select().from(topics).where(eq(topics.id, first.topicId));
    expect((updated.metadata as any).workingDirectory).toBe('/repo/worktree');
    expect((updated.metadata as any).heteroSessionId).toBe('s1');
  });

  describe('topic metadata on re-import', () => {
    const importOnce = async () => {
      const [{ topicId }] = await new HeteroSessionImporterRepo(serverDB, userId).importSessions({
        agentId,
        sessions: [basePayload()],
      });
      return topicId;
    };
    const readMetadata = async (topicId: string) => {
      const [topic] = await serverDB.select().from(topics).where(eq(topics.id, topicId));
      return topic.metadata as Record<string, any>;
    };
    const reimport = () =>
      new HeteroSessionImporterRepo(serverDB, userId).importSessions({
        agentId,
        sessions: [
          {
            ...basePayload(),
            sourceEndAt: '2026-07-02T00:00:00.000Z',
            workingDirectory: '/repo/next',
          },
        ],
      });

    /** Commits `write` after the next import has read the topic and before it updates the row. */
    const writeDuringImport = (write: (db: LobeChatDatabase) => Promise<unknown>) => {
      const transaction = serverDB.transaction.bind(serverDB);
      vi.spyOn(serverDB, 'transaction').mockImplementationOnce((run: any) =>
        transaction(async (tx: any) => {
          vi.spyOn(tx, 'update').mockImplementationOnce((table: any) => ({
            set: (values: any) => ({
              where: async (condition: any) => {
                // PGlite has a single connection, held by this transaction.
                await write(process.env.TEST_SERVER_DB === '1' ? serverDB : tx);
                return tx.update(table).set(values).where(condition);
              },
            }),
          }));
          return run(tx);
        }),
      );
    };

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('keeps what a live run writes while the import is under way', async () => {
      const topicId = await importOnce();
      await new TopicModel(serverDB, userId).updateMetadata(topicId, {
        runningOperation: { assistantMessageId: 'm1', operationId: 'op-1' } as any,
      });

      writeDuringImport(async (db) => {
        const model = new TopicModel(db, userId);
        await model.takeRunningOperation(topicId, 'op-1');
        await model.updateMetadata(topicId, { heteroSessionId: 's1-resumed' });
      });
      await reimport();

      expect(await readMetadata(topicId)).toMatchObject({
        heteroSessionId: 's1-resumed',
        heteroSourceEndAt: '2026-07-02T00:00:00.000Z',
        // The run settled during the import; its marker must not come back.
        runningOperation: null,
        workingDirectory: '/repo/next',
      });
    });

    it('changes only the keys of the source, at the top level', async () => {
      const topicId = await importOnce();
      const metadata = {
        heteroSourceEndAt: '2026-07-01T00:00:02.000Z',
        nested: { empty: null, list: [1, { a: 'b' }], workingDirectory: '/nested' },
        runningOperation: null,
        workingDirectory: '/repo',
      };
      await serverDB
        .update(topics)
        .set({ metadata: metadata as any })
        .where(eq(topics.id, topicId));

      await reimport();

      // A key the topic no longer has (`importedFrom`) is not brought back.
      expect(await readMetadata(topicId)).toEqual({
        ...metadata,
        heteroSourceEndAt: '2026-07-02T00:00:00.000Z',
        workingDirectory: '/repo/next',
      });
    });

    it('starts from an empty object when the topic has no metadata', async () => {
      const topicId = await importOnce();
      await serverDB.update(topics).set({ metadata: null }).where(eq(topics.id, topicId));

      await reimport();

      expect(await readMetadata(topicId)).toEqual({
        heteroSourceEndAt: '2026-07-02T00:00:00.000Z',
        workingDirectory: '/repo/next',
      });
    });
  });

  it('scopes lookups to the active workspace and skips a session imported in another scope', async () => {
    await serverDB
      .insert(workspaces)
      .values({ id: 'ws-1', name: 'Team', primaryOwnerId: userId, slug: 'team-ws' });
    const personalRepo = new HeteroSessionImporterRepo(serverDB, userId);
    const workspaceRepo = new HeteroSessionImporterRepo(serverDB, userId, 'ws-1');

    const [personal] = await personalRepo.importSessions({ agentId, sessions: [basePayload()] });

    // (clientId, userId) is globally unique: importing the same session from a
    // workspace must NOT silently append to the personal topic, and must not
    // fail the batch either: the session after it still gets imported
    const other = basePayload();
    other.sessionId = 's3';
    other.topicClientId = 'claude-code-session-s3';
    other.messages = other.messages.map((m) => ({
      ...m,
      clientId: `other-${m.clientId}`,
      ...(m.parentClientId && { parentClientId: `other-${m.parentClientId}` }),
    }));
    const [skipped, imported] = await workspaceRepo.importSessions({
      agentId,
      sessions: [basePayload(), other],
    });
    expect(skipped).toMatchObject({
      created: false,
      insertedMessages: 0,
      skippedReason: 'other_scope',
      topicId: personal.topicId,
    });
    expect(imported).toMatchObject({ created: true, insertedMessages: 3 });
    const personalRows = await serverDB
      .select()
      .from(messages)
      .where(eq(messages.topicId, personal.topicId));
    expect(personalRows).toHaveLength(3);
    expect(personalRows.every((r) => r.workspaceId === null)).toBe(true);

    // a session imported IN the workspace lands there and stays scope-local
    const wsPayload = basePayload();
    wsPayload.sessionId = 's2';
    wsPayload.topicClientId = 'claude-code-session-s2';
    for (const m of wsPayload.messages) {
      m.clientId = `ws-${m.clientId}`;
      if (m.parentClientId) m.parentClientId = `ws-${m.parentClientId}`;
    }
    const [team] = await workspaceRepo.importSessions({ agentId, sessions: [wsPayload] });
    expect(team.created).toBe(true);

    // status badges are scoped: each side only reports its own scope's topics
    const personalStatus = await personalRepo.getImportStatus();
    const teamStatus = await workspaceRepo.getImportStatus();
    expect(personalStatus.imported.map((i) => i.topicId)).toEqual([personal.topicId]);
    expect(teamStatus.imported.map((i) => i.topicId).sort()).toEqual(
      [imported.topicId, team.topicId].sort(),
    );
  });

  it('seeds incremental timestamps past the already-imported tail', async () => {
    const repo = new HeteroSessionImporterRepo(serverDB, userId);
    // codex-style: every record repeats the same source timestamp
    const t = '2026-07-01T00:00:00.000Z';
    const flat = basePayload();
    for (const m of flat.messages) m.createdAt = t;
    await repo.importSessions({ agentId, sessions: [flat] });

    const grown = basePayload();
    for (const m of grown.messages) m.createdAt = t;
    grown.messages.push({
      clientId: 'cc-s1-a2',
      content: 'synced follow-up',
      createdAt: t,
      parentClientId: 'cc-s1-r1',
      role: 'assistant',
    });
    const [second] = await repo.importSessions({ agentId, sessions: [grown] });
    expect(second.insertedMessages).toBe(1);

    const rows = await serverDB
      .select()
      .from(messages)
      .where(eq(messages.topicId, second.topicId))
      .orderBy(messages.createdAt);
    // the synced tail must sort AFTER the rows bumped to t+1, t+2 on first import
    expect(rows.map((r) => r.clientId)).toEqual(['cc-s1-u1', 'cc-s1-a1', 'cc-s1-r1', 'cc-s1-a2']);
  });

  describe('getImportStatus', () => {
    it('reports imported topics and flags LobeHub-originated sessions as linked', async () => {
      const repo = new HeteroSessionImporterRepo(serverDB, userId);
      await repo.importSessions({ agentId, sessions: [basePayload()] });
      // a live-run topic carries heteroSessionId in metadata but has no import clientId
      await serverDB.insert(topics).values({
        agentId,
        id: 'tpc_live_run',
        metadata: { heteroSessionId: 's-live' },
        title: 'live run',
        userId,
      });

      const status = await repo.getImportStatus();

      expect(status.imported).toHaveLength(1);
      expect(status.imported[0]).toMatchObject({
        messageCount: 3,
        sourceEndAt: '2026-07-01T00:00:02.000Z',
        topicClientId: 'claude-code-session-s1',
      });
      expect(status.linked).toEqual(['s-live']);
    });

    it('ignores topics that are neither imported sessions nor live hetero runs', async () => {
      const repo = new HeteroSessionImporterRepo(serverDB, userId);
      await repo.importSessions({ agentId, sessions: [basePayload()] });
      // an ordinary chat topic must not leak into either bucket
      await serverDB
        .insert(topics)
        .values({ agentId, id: 'tpc_plain', title: 'plain chat', userId });

      const status = await repo.getImportStatus();

      expect(status.imported.map((i) => i.topicClientId)).toEqual(['claude-code-session-s1']);
      expect(status.linked).toEqual([]);
    });
  });

  describe('repeated clientIds in one payload', () => {
    // Kimi numbers the tool calls of every step from zero, and app versions
    // before the parser fix derive the clientId from that number alone.
    const step = (parentClientId: string, output: string) => {
      const [, call, result] = basePayload().messages;
      return [
        { ...call, clientId: 'codex-s1-call-Bash:0', content: `run ${output}`, parentClientId },
        {
          ...result,
          clientId: 'codex-s1-result-Bash:0',
          content: output,
          parentClientId: 'codex-s1-call-Bash:0',
        },
      ];
    };
    const repeatedPayload = (): HeteroSessionImportPayload => {
      const payload = basePayload();
      return {
        ...payload,
        messages: [
          payload.messages[0],
          ...step('cc-s1-u1', 'first'),
          ...step('codex-s1-result-Bash:0', 'second'),
        ],
      };
    };
    const storedChain = async () => {
      const rows = await serverDB
        .select()
        .from(messages)
        .where(eq(messages.userId, userId))
        .orderBy(messages.createdAt);
      const contentOf = new Map(rows.map((row) => [row.id, row.content]));
      return rows.map((row) => [row.content, row.parentId ? contentOf.get(row.parentId) : null]);
    };
    const expectedChain = [
      ['hello', null],
      ['run first', 'hello'],
      ['first', 'run first'],
      ['run second', 'first'],
      ['second', 'run second'],
    ];

    it('imports every message as one linear chain', async () => {
      const repo = new HeteroSessionImporterRepo(serverDB, userId);

      const [result] = await repo.importSessions({ agentId, sessions: [repeatedPayload()] });

      expect(result.insertedMessages).toBe(5);
      expect(await storedChain()).toEqual(expectedChain);
      expect(await serverDB.select().from(messagePlugins)).toHaveLength(2);
    });

    it('stays idempotent and only appends the new part of a grown session', async () => {
      const repo = new HeteroSessionImporterRepo(serverDB, userId);
      await repo.importSessions({ agentId, sessions: [repeatedPayload()] });

      const [again] = await repo.importSessions({ agentId, sessions: [repeatedPayload()] });
      expect(again).toMatchObject({ insertedMessages: 0, skippedMessages: 5 });

      const grown = repeatedPayload();
      grown.messages.push(...step('codex-s1-result-Bash:0', 'third'));
      const [result] = await repo.importSessions({ agentId, sessions: [grown] });

      expect(result).toMatchObject({ insertedMessages: 2, skippedMessages: 5 });
      expect(await storedChain()).toEqual([
        ...expectedChain,
        ['run third', 'second'],
        ['third', 'run third'],
      ]);
    });
  });

  it('keeps sessions independent: one failing session does not roll back others', async () => {
    const repo = new HeteroSessionImporterRepo(serverDB, userId);
    const bad = basePayload();
    bad.sessionId = 's2';
    bad.topicClientId = 'claude-code-session-s2';
    // force a failure: message referencing an agent that does not exist
    const ok = basePayload();

    const results = await repo
      .importSessions({ agentId: 'missing-agent', sessions: [bad] })
      .catch(() => null);
    expect(results).toBeNull();

    const [okResult] = await repo.importSessions({ agentId, sessions: [ok] });
    expect(okResult.insertedMessages).toBe(3);
  });
});
