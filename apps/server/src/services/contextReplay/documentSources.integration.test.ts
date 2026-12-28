// @vitest-environment node
import { MessagesEngine, withContextReplays } from '@lobechat/context-engine';
import type { ContextReplaySnapshot, UIChatMessage } from '@lobechat/types';
import { eq, inArray, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentDocumentModel, PolicyLoad } from '@/database/models/agentDocuments';
import {
  agentDocuments,
  agents,
  documents,
  files,
  messagePlugins,
  messages,
  topicDocuments,
  topics,
  users,
} from '@/database/schemas';
import { redisService } from '@/server/services/redis';
import { toAgentContextDocuments } from '@/utils/agentDocumentContextMapping';

import { heldAgentDocuments, loadContextReplays, revokedContextSources } from './index';

const db = await getTestDB();
const userId = 'document-sources-user';
const agentId = 'document-sources-agent';
const topicId = 'document-sources-topic';
const ctx = { agentId, db, topicId, userId };
const model = new AgentDocumentModel(db, userId);
const startedAt = new Date('2026-02-01T00:00:00Z');
const seededAt = new Date('2026-01-01T00:00:00Z');

beforeEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId });
  await db.insert(topics).values({ createdAt: startedAt, id: topicId, userId });
  await db.insert(messages).values(
    ['u1', 'a1', 'u2', 'a2'].map((id, index) => ({
      agentId,
      content: id,
      createdAt: new Date(startedAt.getTime() + index * 1000),
      id: `document-sources-${id}`,
      role: id.startsWith('u') ? 'user' : 'assistant',
      topicId,
      userId,
    })),
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  await db.delete(users).where(eq(users.id, userId));
});

/** Bulk progressive documents; a higher index is more recently updated. */
const seed = async (count: number) => {
  await db.execute(sql`
    INSERT INTO documents
      (id, file_type, filename, source, source_type, title, total_char_count, total_line_count,
        user_id)
    SELECT 'docs_sources_' || n, 'markdown', 'bulk-' || n || '.md', 'test://bulk-' || n, 'agent',
      'Bulk ' || n, 10, 1, ${userId}
    FROM generate_series(0, ${count - 1}::int) n
  `);
  await db.execute(sql`
    INSERT INTO agent_documents (agent_id, document_id, policy_load, updated_at, user_id)
    SELECT ${agentId}, 'docs_sources_' || n, ${PolicyLoad.PROGRESSIVE},
      ${seededAt.toISOString()}::timestamptz + n * interval '1 second', ${userId}
    FROM generate_series(0, ${count - 1}::int) n
  `);
  // Tables filled a moment ago have no statistics, and the planner guesses wrong without them.
  await db.execute(sql`ANALYZE ${agentDocuments}`);
  await db.execute(sql`ANALYZE ${documents}`);
};
/** A raw `always` document: its body is injected, its id is not. */
const createRules = async () => {
  const doc = await model.create(agentId, 'rules.md', 'BODY OF RULES', {
    policyLoad: PolicyLoad.ALWAYS,
  });
  await db.update(agentDocuments).set({ updatedAt: seededAt }).where(eq(agentDocuments.id, doc.id));
  return doc;
};
const setAccess = (id: string, accessSelf: number) =>
  db.update(agentDocuments).set({ accessSelf }).where(eq(agentDocuments.id, id));

const message = (id: string) =>
  ({
    content: id.startsWith('u') ? `question ${id}` : `ANSWER ${id}`,
    id: `document-sources-${id}`,
    role: id.startsWith('u') ? 'user' : 'assistant',
  }) as UIChatMessage;

/** A search that quotes `ids`, as the tool row that follows the assistant message `parent`. */
const searchResult = (parent: string, ids: string[]) =>
  ({
    content: ids.map((id) => `<document id="${id}">EXCERPT OF ${id}</document>`).join('\n'),
    id: `document-sources-${parent}-tool`,
    plugin: {
      apiName: 'searchKnowledgeBase',
      arguments: '{"query":"plan"}',
      identifier: 'builtin-knowledge-base',
      type: 'builtin',
    },
    pluginState: { documents: ids.map((documentId) => ({ documentId })) },
    role: 'tool',
    tool_call_id: `call-${parent}`,
  }) as unknown as UIChatMessage;
const calling = (id: string) =>
  ({
    ...message(id),
    tools: [
      {
        apiName: 'searchKnowledgeBase',
        arguments: '{"query":"plan"}',
        id: `call-${id}`,
        identifier: 'builtin-knowledge-base',
        type: 'builtin',
      },
    ],
  }) as UIChatMessage;

/** One model call: load the snapshots, build the prompt, check it again before dispatch. */
const step = async (history: (string | UIChatMessage)[], invocation: string) => {
  const invocationId = `document-sources-${invocation}`;
  const conversation = history.map((item) => (typeof item === 'string' ? message(item) : item));
  const { snapshots } = await loadContextReplays(ctx, [
    ...conversation.map(({ id }) => id),
    invocationId,
  ]);
  const result = await new MessagesEngine({
    agentDocuments: toAgentContextDocuments(await model.findContextByAgent(agentId)),
    contextReplay: {
      findHeldDocuments: (ids) => heldAgentDocuments(ctx, ids),
      invocationId,
      validateSources: (ids) => revokedContextSources(ctx, ids),
    },
    messages: withContextReplays(conversation, snapshots),
    model: 'gpt-4',
    provider: 'openai',
    systemRole: 'role',
  }).process();
  const snapshot = result.metadata.contextReplaySnapshot!;
  const revokedBeforeDispatch = await revokedContextSources(ctx, snapshot.sourceIds);
  return { revokedBeforeDispatch, snapshot, snapshots, text: JSON.stringify(result.messages) };
};

/** `snapshot` as it was written when every document of the agent counted as a source. */
const asLegacy = async ({
  injectedSourcesOnly: _,
  ...snapshot
}: ContextReplaySnapshot): Promise<ContextReplaySnapshot> => {
  const rows = await db
    .select({ id: agentDocuments.id })
    .from(agentDocuments)
    .where(eq(agentDocuments.agentId, agentId));
  const every = rows.map(({ id }) => `document:${id}`);
  return {
    ...snapshot,
    changes: snapshot.changes.map((change) => ({
      ...change,
      sourceIds: change.key.startsWith('AgentDocument') ? every : change.sourceIds,
    })),
    sourceIds: [...new Set([...snapshot.sourceIds, ...every])],
  };
};

/** Holds snapshots the way Redis would, since a test has none. */
const store = (...initial: ContextReplaySnapshot[]) => {
  const stored = new Map(initial.map((snapshot) => [snapshot.invocationId, snapshot]));
  vi.spyOn(redisService.contextReplay, 'getMany').mockImplementation(async (_userId, ids) => ({
    snapshots: Object.fromEntries(
      ids.flatMap((id) => (stored.has(id) ? [[id, structuredClone(stored.get(id)!)]] : [])),
    ),
    storeFailed: false,
  }));
  vi.spyOn(redisService.contextReplay, 'replace').mockImplementation(async (_userId, next) => {
    for (const snapshot of next) stored.set(snapshot.invocationId, structuredClone(snapshot));
  });
  return stored;
};

describe('agent documents as context sources', () => {
  it('checks a bounded number of documents per call, however many the agent has', async () => {
    store();
    const checks = vi.spyOn(AgentDocumentModel.prototype, 'listUnreadableRefs');
    const measure = async () => {
      checks.mockClear();
      const { snapshot } = await step(['u1'], 'a1');
      return {
        refs: checks.mock.calls.map(([, refs]) => refs.length),
        size: JSON.stringify(snapshot).length,
      };
    };

    await seed(300);
    const small = await measure();
    await db.delete(documents).where(eq(documents.userId, userId));
    await seed(3000);
    const large = await measure();

    expect(small.refs).toEqual([100, 100]);
    expect(large.refs).toEqual([100, 100]);
    expect(large.size).toBeLessThan(small.size * 1.1);
  });

  it('shortens a legacy snapshot once and keeps what it showed the model', async () => {
    await seed(1000);
    const rules = await createRules();
    store();
    const first = await step(['u1'], 'a1');
    const legacy = await asLegacy(first.snapshot);
    expect(legacy.sourceIds).toHaveLength(1001);
    const stored = store(legacy);
    const narrowing = vi.spyOn(AgentDocumentModel.prototype, 'listPossiblyInjectedBindingIds');
    const checks = vi.spyOn(AgentDocumentModel.prototype, 'listUnreadableRefs');

    const next = await step(['u1', 'a1', 'u2'], 'a2');
    await step(['u1', 'a1', 'u2'], 'a2');

    expect(narrowing).toHaveBeenCalledTimes(1);
    for (const [, refs] of checks.mock.calls) expect(refs.length).toBeLessThanOrEqual(101);
    expect(stored.get(legacy.invocationId)?.sourceIds.toSorted()).toEqual(
      first.snapshot.sourceIds.toSorted(),
    );
    expect(first.snapshot.sourceIds).toContain(`document:${rules.id}`);
    expect(next.snapshot.sourceIds).toHaveLength(101);
    expect(next.snapshot.injectedSourcesOnly).toBe(true);
    expect(next.text).toContain('ANSWER a1');
  });

  it.each([
    ['lost READ access', (id: string) => setAccess(id, 0)],
    [
      'was permanently deleted',
      (id: string) => db.delete(agentDocuments).where(eq(agentDocuments.id, id)),
    ],
  ])('drops a legacy history that carried a document which %s', async (_case, revoke) => {
    await seed(1000);
    const rules = await createRules();
    store();
    const first = await step(['u1'], 'a1');
    expect(first.text).toContain('BODY OF RULES');
    store(await asLegacy(first.snapshot));

    await revoke(rules.id);
    const next = await step(['u1', 'a1', 'u2'], 'a2');

    expect(next.text).not.toContain('ANSWER a1');
    expect(next.text).toContain('question u2');
    expect(next.revokedBeforeDispatch).toEqual([]);
  });

  it('still drops it when access is lost after the snapshot was shortened', async () => {
    await seed(1000);
    const rules = await createRules();
    store();
    const first = await step(['u1'], 'a1');
    store(await asLegacy(first.snapshot));
    expect((await step(['u1', 'a1', 'u2'], 'a2')).text).toContain('ANSWER a1');

    await setAccess(rules.id, 0);
    expect((await step(['u1', 'a1', 'u2'], 'a2')).text).not.toContain('ANSWER a1');
  });

  it('keeps a document that was injected in full and has since become progressive', async () => {
    await seed(1000);
    const rules = await createRules();
    store();
    const first = await step(['u1'], 'a1');
    const stored = store(await asLegacy(first.snapshot));
    await db
      .update(agentDocuments)
      .set({ policyLoad: PolicyLoad.PROGRESSIVE })
      .where(eq(agentDocuments.id, rules.id));

    await step(['u1', 'a1', 'u2'], 'a2');
    expect(stored.get(first.snapshot.invocationId)?.sourceIds).toContain(`document:${rules.id}`);
  });

  it.each([
    ['removed', { deletedAt: new Date(), policyLoad: PolicyLoad.DISABLED }],
    ['paused', { policyLoad: PolicyLoad.DISABLED }],
  ])('keeps the history but stops injecting a document that is %s', async (_case, change) => {
    await seed(1000);
    const rules = await createRules();
    store();
    const first = await step(['u1'], 'a1');
    store(await asLegacy(first.snapshot));

    await db
      .update(agentDocuments)
      .set(change)
      .where(inArray(agentDocuments.id, [rules.id]));
    const next = await step(['u1', 'a1', 'u2'], 'a2');

    expect(next.text).toContain('ANSWER a1');
    expect(next.snapshot.changes.map(({ key }) => key)).toContain('AgentDocumentContextInjector');
    expect(JSON.stringify(next.snapshot.changes)).not.toContain('BODY OF RULES');
  });

  it('fails the call instead of trusting a legacy list it could not judge', async () => {
    await seed(300);
    store();
    const first = await step(['u1'], 'a1');
    const legacy = await asLegacy(first.snapshot);
    const stored = store(legacy);
    vi.spyOn(AgentDocumentModel.prototype, 'listPossiblyInjectedBindingIds').mockRejectedValue(
      new Error('connection reset'),
    );

    await expect(step(['u1', 'a1', 'u2'], 'a2')).rejects.toThrow('connection reset');
    expect(stored.get(legacy.invocationId)).toEqual(legacy);
  });

  describe('documents reached through a tool', () => {
    const unlisted = 'docs_sources_0';
    const bindingOf = async (documentId: string) =>
      (await db.select().from(agentDocuments).where(eq(agentDocuments.documentId, documentId)))[0]
        .id;
    const revocations = [
      ['lost READ access', (id: string) => setAccess(id, 0)],
      [
        'was permanently deleted',
        (id: string) => db.delete(agentDocuments).where(eq(agentDocuments.id, id)),
      ],
    ] as const;

    it.each(revocations)(
      'drops answers built on an excerpt of an unlisted document which %s',
      async (_case, revoke) => {
        await seed(300);
        const stored = store();
        const asked = ['u1', calling('a1'), searchResult('a1', [unlisted])];
        const answered = await step(asked, 'a2');
        expect(answered.snapshot.sourceIds).toContain(`document:${await bindingOf(unlisted)}`);
        stored.set(answered.snapshot.invocationId, answered.snapshot);

        await revoke(await bindingOf(unlisted));
        const next = await step([...asked, 'a2', 'u2'], 'a3');

        expect(next.text).not.toContain('ANSWER a2');
        expect(next.text).not.toContain('EXCERPT OF');
        expect(next.text).toContain('question u2');
      },
    );

    it.each(revocations)(
      'drops the excerpt itself mid-run when its document %s',
      async (_case, revoke) => {
        await seed(300);
        const stored = store();
        const asked = [
          'u1',
          calling('a1'),
          searchResult('a1', [unlisted]),
          calling('a2'),
          searchResult('a2', ['docs_sources_299']),
        ];
        const second = await step(asked.slice(0, 3), 'a2');
        stored.set(second.snapshot.invocationId, second.snapshot);

        await revoke(await bindingOf(unlisted));
        const next = await step(asked, 'a3');

        expect(next.text).not.toContain(`EXCERPT OF ${unlisted}`);
        expect(next.text).toContain('question u1');
      },
    );

    it('keeps the history when the document was only removed, or never was the agent’s', async () => {
      await seed(300);
      const page = 'docs_LibraryPage';
      await db.insert(documents).values({
        fileType: 'markdown',
        filename: 'page.md',
        id: page,
        source: 'test://page',
        sourceType: 'agent',
        title: 'Page',
        totalCharCount: 1,
        totalLineCount: 1,
        userId,
      });
      const stored = store();
      const asked = ['u1', calling('a1'), searchResult('a1', [unlisted, page])];
      const answered = await step(asked, 'a2');
      expect(JSON.stringify(answered.snapshot.sourceIds)).not.toContain(page);
      stored.set(answered.snapshot.invocationId, answered.snapshot);

      await db
        .update(agentDocuments)
        .set({ deletedAt: new Date(), policyLoad: PolicyLoad.DISABLED })
        .where(eq(agentDocuments.documentId, unlisted));
      const next = await step([...asked, 'a2', 'u2'], 'a3');

      expect(next.text).toContain('ANSWER a2');
    });

    it('recognises a document by the uploaded file a search quotes', async () => {
      await seed(300);
      await db
        .insert(files)
        .values({ fileType: 'pdf', id: 'file_Sources', name: 'a.pdf', size: 1, url: 'a', userId });
      await db.update(documents).set({ fileId: 'file_Sources' }).where(eq(documents.id, unlisted));
      store();

      const { snapshot } = await step(
        ['u1', calling('a1'), searchResult('a1', ['file_Sources'])],
        'a2',
      );
      expect(snapshot.sourceIds).toContain(`document:${await bindingOf(unlisted)}`);
    });

    it('keeps documents the conversation’s tools named when it shortens a legacy snapshot', async () => {
      await seed(1000);
      // The tool row is in the conversation but outside the window the caller loaded.
      await db.insert(messages).values({
        agentId,
        content: `<document id="docs_sources_1">x</document>`,
        createdAt: startedAt,
        id: 'document-sources-t0',
        role: 'tool',
        topicId,
        userId,
      });
      await db.insert(messagePlugins).values({
        id: 'document-sources-t0',
        state: { id: await bindingOf('docs_sources_2') },
        userId,
      });
      store();
      const first = await step(['u1'], 'a1');
      const stored = store(await asLegacy(first.snapshot));

      await step(['u1', 'a1', 'u2'], 'a2');

      const kept = stored.get(first.snapshot.invocationId)!.sourceIds;
      expect(kept).toHaveLength(102);
      expect(kept).toContain(`document:${await bindingOf('docs_sources_1')}`);
      expect(kept).toContain(`document:${await bindingOf('docs_sources_2')}`);
    });
  });

  it('keeps documents the user brought into the conversation when it shortens a legacy snapshot', async () => {
    await seed(1000);
    const bindingOf = async (documentId: string) =>
      (await db.select().from(agentDocuments).where(eq(agentDocuments.documentId, documentId)))[0]
        .id;
    // Neither the message nor the snapshot that carried the content is loaded any more.
    await db.insert(messages).values({
      agentId,
      content: `<refer_document name="Plan" id="${await bindingOf('docs_sources_1')}" /> \\<refer\\_document name="B" id="docs\\_sources\\_2" />`,
      createdAt: startedAt,
      id: 'document-sources-u0',
      role: 'user',
      topicId,
      userId,
    });
    await db.insert(topicDocuments).values({ documentId: 'docs_sources_3', topicId, userId });
    store();
    const first = await step(['u1'], 'a1');
    const stored = store(await asLegacy(first.snapshot));

    await step(['u1', 'a1', 'u2'], 'a2');

    const kept = stored.get(first.snapshot.invocationId)!.sourceIds;
    for (const id of ['docs_sources_1', 'docs_sources_2', 'docs_sources_3'])
      expect(kept).toContain(`document:${await bindingOf(id)}`);
    expect(kept).toHaveLength(103);
  });

  it('compares a legacy list with the start of the conversation, not of the loaded window', async () => {
    await seed(1000);
    const rules = await createRules();
    store();
    const first = await step(['u1'], 'a1');
    const stored = store(await asLegacy(first.snapshot));
    // An earlier message the caller did not load; `rules` became progressive in between.
    await db.insert(messages).values({
      agentId,
      content: 'earlier',
      createdAt: new Date('2025-12-01T00:00:00Z'),
      id: 'document-sources-u0',
      role: 'user',
      topicId,
      userId,
    });
    await db
      .update(agentDocuments)
      .set({ policyLoad: PolicyLoad.PROGRESSIVE, updatedAt: new Date('2025-12-15T00:00:00Z') })
      .where(eq(agentDocuments.id, rules.id));

    await step(['u1', 'a1', 'u2'], 'a2');
    expect(stored.get(first.snapshot.invocationId)?.sourceIds).toContain(`document:${rules.id}`);
  });

  it('counts from the creation of the topic when its first messages were deleted', async () => {
    await seed(1000);
    const rules = await createRules();
    store();
    const first = await step(['u1'], 'a1');
    const stored = store(await asLegacy(first.snapshot));
    await db
      .update(topics)
      .set({ createdAt: new Date('2025-12-01T00:00:00Z') })
      .where(eq(topics.id, topicId));
    await db
      .update(agentDocuments)
      .set({ policyLoad: PolicyLoad.PROGRESSIVE, updatedAt: new Date('2025-12-15T00:00:00Z') })
      .where(eq(agentDocuments.id, rules.id));

    await step(['u1', 'a1', 'u2'], 'a2');
    expect(stored.get(first.snapshot.invocationId)?.sourceIds).toContain(`document:${rules.id}`);
  });

  it('does not store snapshots it could not read from the store', async () => {
    await seed(300);
    store();
    const first = await step(['u1'], 'a1');
    const legacy = await asLegacy(first.snapshot);
    vi.spyOn(redisService.contextReplay, 'getMany').mockResolvedValue({
      snapshots: { [legacy.invocationId]: legacy },
      storeFailed: true,
    });
    const replace = vi.spyOn(redisService.contextReplay, 'replace').mockResolvedValue();

    const next = await step(['u1', 'a1', 'u2'], 'a2');
    expect(next.snapshot.sourceIds).toHaveLength(100);
    expect(replace).not.toHaveBeenCalled();
  });
});
