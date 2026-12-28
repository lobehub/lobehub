// @vitest-environment node
import { MessagesEngine, withContextReplays } from '@lobechat/context-engine';
import type { ContextReplaySnapshot, UIChatMessage } from '@lobechat/types';
import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { AgentDocumentModel, PolicyLoad } from '@/database/models/agentDocuments';
import { agentDocuments, agents, documents, messages, topics, users } from '@/database/schemas';
import { redisService } from '@/server/services/redis';
import { toAgentContextDocuments } from '@/utils/agentDocumentContextMapping';

import { loadContextReplays, revokedContextSources } from './index';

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
  await db.insert(topics).values({ id: topicId, userId });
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
  const rows = Array.from({ length: count }, (_, index) => ({
    fileType: 'markdown',
    filename: `bulk-${index}.md`,
    id: `docs_sources_${index}`,
    source: `test://bulk-${index}`,
    sourceType: 'agent' as const,
    title: `Bulk ${index}`,
    totalCharCount: 10,
    totalLineCount: 1,
    userId,
  }));
  await db.insert(documents).values(rows);
  await db.insert(agentDocuments).values(
    rows.map(({ id }, index) => ({
      agentId,
      documentId: id,
      policyLoad: PolicyLoad.PROGRESSIVE,
      updatedAt: new Date(seededAt.getTime() + index * 1000),
      userId,
    })),
  );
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

/** One model call: load the snapshots, build the prompt, check it again before dispatch. */
const step = async (history: string[], invocation: string) => {
  const invocationId = `document-sources-${invocation}`;
  const conversation = history.map(message);
  const { snapshots } = await loadContextReplays(ctx, [
    ...conversation.map(({ id }) => id),
    invocationId,
  ]);
  const result = await new MessagesEngine({
    agentDocuments: toAgentContextDocuments(await model.findContextByAgent(agentId)),
    contextReplay: {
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
});
