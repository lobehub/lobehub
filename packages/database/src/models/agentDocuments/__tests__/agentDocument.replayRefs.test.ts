// @vitest-environment node
import { sharedConversationDocumentAccessScope } from '@lobechat/types';
import { eq, inArray, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agentDocuments, agents, documents, users } from '../../../schemas';
import type { LobeChatDatabase } from '../../../type';
import { AgentDocumentModel, PolicyLoad } from '../agentDocument';
import { AgentAccess } from '../types';

const userId = 'replay-refs-user';
const otherUserId = 'replay-refs-other-user';
const agentId = 'replay-refs-agent';
const otherAgentId = 'replay-refs-agent-2';
const missingId = '00000000-0000-4000-8000-000000000000';

const serverDB: LobeChatDatabase = await getTestDB();
let model: AgentDocumentModel;

beforeEach(async () => {
  await serverDB.delete(users);
  await serverDB.insert(users).values([{ id: userId }, { id: otherUserId }]);
  await serverDB.insert(agents).values([
    { id: agentId, userId },
    { id: otherAgentId, userId },
  ]);
  model = new AgentDocumentModel(serverDB, userId);
});

const removeAccess = (id: string, access: AgentAccess) =>
  serverDB
    .update(agentDocuments)
    .set({ accessSelf: sql`${agentDocuments.accessSelf} & ~${access}::int` })
    .where(eq(agentDocuments.id, id));

/** Inserts readable progressive documents in bulk and returns their binding ids. */
const seedProgressive = async (count: number) => {
  const rows = Array.from({ length: count }, (_, index) => ({
    fileType: 'markdown',
    filename: `bulk-${index}.md`,
    id: `docs_bulk_${index}`,
    source: `test://bulk-${index}`,
    sourceType: 'agent' as const,
    totalCharCount: 1,
    totalLineCount: 1,
    userId,
  }));
  await serverDB.insert(documents).values(rows);
  const bindings = await serverDB
    .insert(agentDocuments)
    .values(
      rows.map(({ id }) => ({
        agentId,
        documentId: id,
        policyLoad: PolicyLoad.PROGRESSIVE,
        userId,
      })),
    )
    .returning({ id: agentDocuments.id });
  return bindings.map(({ id }) => id);
};

describe('AgentDocumentModel.listUnreadableRefs', () => {
  it('returns only the refs without a readable binding, however many are asked about', async () => {
    const readable = await seedProgressive(1500);
    const noRead = await model.create(agentId, 'no-read.md', 'x');
    await removeAccess(noRead.id, AgentAccess.READ);

    expect(await model.listUnreadableRefs(agentId, readable)).toEqual([]);
    expect(
      (
        await model.listUnreadableRefs(agentId, [...readable, noRead.id, missingId, 'docs_gone'])
      ).sort(),
    ).toEqual([missingId, noRead.id, 'docs_gone'].sort());
  });

  it('looks each ref up by key instead of reading every document of the agent', async () => {
    const readable = await seedProgressive(1500);
    await serverDB.execute(sql`ANALYZE ${agentDocuments}`);
    const statements: { params: unknown[]; sql: string }[] = [];
    const session = (serverDB as any).session;
    const prepare = session.prepareQuery;
    session.prepareQuery = function (query: { params: unknown[]; sql: string }, ...rest: any[]) {
      statements.push(query);
      return prepare.call(this, query, ...rest);
    };
    try {
      await model.listUnreadableRefs(agentId, readable.slice(0, 5));
    } finally {
      session.prepareQuery = prepare;
    }

    const [statement] = statements;
    const parts = statement.sql.split(/\$\d+/);
    const query = sql.join(
      parts.flatMap((part, index) =>
        index === 0 ? [sql.raw(part)] : [sql`${statement.params[index - 1]}`, sql.raw(part)],
      ),
    );
    const plan = await serverDB.execute(sql`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`);
    // Rows the binding table gave up, over every loop: one per ref, not one per document.
    const scanned = [
      ...JSON.stringify(plan.rows).matchAll(/"Relation Name":"agent_documents"[^{}]*/g),
    ].map(([node]) => {
      const read = (key: string) => Number(node.match(new RegExp(`"${key}":([\\d.]+)`))?.[1] ?? 0);
      return (read('Actual Rows') + read('Rows Removed by Filter')) * read('Actual Loops');
    });
    expect(scanned.length).toBeGreaterThan(0);
    expect(scanned.reduce((sum, rows) => sum + rows, 0)).toBeLessThanOrEqual(10);
  });

  it('accepts binding and document ids, and answers in the form it was asked', async () => {
    const live = await model.create(agentId, 'live.md', 'x');
    const noRead = await model.create(agentId, 'no-read.md', 'x');
    await removeAccess(noRead.id, AgentAccess.READ);

    expect(
      (
        await model.listUnreadableRefs(agentId, [
          live.id,
          live.id.toUpperCase(),
          live.documentId,
          noRead.id,
          noRead.documentId,
          `it's "quoted", {odd}`,
          '',
        ])
      ).sort(),
    ).toEqual([noRead.id, noRead.documentId, `it's "quoted", {odd}`, ''].sort());
    expect(await model.listUnreadableRefs(agentId, [])).toEqual([]);
  });

  it('keeps a soft-deleted document readable until its READ access is taken away', async () => {
    const removed = await model.create(agentId, 'removed.md', 'x');
    await model.delete(removed.id);
    expect(await model.listUnreadableRefs(agentId, [removed.id])).toEqual([]);

    await removeAccess(removed.id, AgentAccess.READ);
    expect(await model.listUnreadableRefs(agentId, [removed.id])).toEqual([removed.id]);
  });

  it('keeps a paused document readable: it stops loading, access is unchanged', async () => {
    const paused = await model.create(agentId, 'paused.md', 'x', {
      policyLoad: PolicyLoad.DISABLED,
    });
    expect(await model.listUnreadableRefs(agentId, [paused.id])).toEqual([]);
  });

  it("does not accept another agent's or another user's document", async () => {
    const other = await model.create(otherAgentId, 'other.md', 'x');
    const mine = await model.create(agentId, 'mine.md', 'x');
    const otherUser = new AgentDocumentModel(serverDB, otherUserId);

    expect(await model.listUnreadableRefs(agentId, [other.id])).toEqual([other.id]);
    expect(await otherUser.listUnreadableRefs(agentId, [mine.id, mine.documentId])).toEqual([
      mine.id,
      mine.documentId,
    ]);
  });

  it('reports a private document in a conversation other people can see', async () => {
    const secret = await model.create(agentId, 'secret.md', 'x', {
      policy: { context: { audience: 'private' } },
    });
    const shared = new AgentDocumentModel(
      serverDB,
      userId,
      undefined,
      sharedConversationDocumentAccessScope,
    );

    expect(await model.listUnreadableRefs(agentId, [secret.id])).toEqual([]);
    expect(await shared.listUnreadableRefs(agentId, [secret.id, secret.documentId])).toEqual([
      secret.id,
      secret.documentId,
    ]);
  });
});

describe('AgentDocumentModel.listPossiblyInjectedBindingIds', () => {
  const before = new Date('2026-01-01T00:00:00Z');
  const options = {
    agentIds: [agentId],
    listedDocumentIds: [],
    unchangedSince: new Date('2026-01-02T00:00:00Z'),
  };
  const backdate = (ids: string[]) =>
    serverDB
      .update(agentDocuments)
      .set({ updatedAt: before })
      .where(inArray(agentDocuments.id, ids));

  it('leaves out only readable documents that stayed progressive the whole time', async () => {
    const progressive = await seedProgressive(300);
    const always = await model.create(agentId, 'always.md', 'x', { policyLoad: PolicyLoad.ALWAYS });
    const noRead = await model.create(agentId, 'no-read.md', 'x');
    await removeAccess(noRead.id, AgentAccess.READ);
    const removed = await model.create(agentId, 'removed.md', 'x');
    await model.delete(removed.id);
    // Was `always` until a moment ago, so an earlier turn may have carried its body.
    const demoted = await model.create(agentId, 'demoted.md', 'x', {
      policyLoad: PolicyLoad.ALWAYS,
    });
    await backdate([...progressive, always.id, noRead.id, removed.id, demoted.id]);
    await serverDB
      .update(agentDocuments)
      .set({ policyLoad: PolicyLoad.PROGRESSIVE })
      .where(eq(agentDocuments.id, demoted.id));

    expect(
      (
        await model.listPossiblyInjectedBindingIds(
          [...progressive, always.id, noRead.id, removed.id, demoted.id, missingId],
          options,
        )
      ).sort(),
    ).toEqual([always.id, noRead.id, removed.id, demoted.id, missingId].sort());
  });

  it('keeps a document the prompt listed by its document id', async () => {
    const parent = await model.create(agentId, 'workflow.md', 'x');
    const child = await model.create(agentId, 'run.md', 'x');
    await backdate([parent.id, child.id]);

    expect(
      await model.listPossiblyInjectedBindingIds([parent.id, child.id], {
        ...options,
        listedDocumentIds: [parent.documentId],
      }),
    ).toEqual([parent.id]);
  });

  it('keeps every document of an agent or user it was not told to judge', async () => {
    const other = await model.create(otherAgentId, 'other.md', 'x');
    await backdate([other.id]);
    const otherUser = new AgentDocumentModel(serverDB, otherUserId);
    const both = { ...options, agentIds: [agentId, otherAgentId] };

    expect(await model.listPossiblyInjectedBindingIds([other.id], options)).toEqual([other.id]);
    expect(await model.listPossiblyInjectedBindingIds([other.id], both)).toEqual([]);
    expect(await otherUser.listPossiblyInjectedBindingIds([other.id], both)).toEqual([other.id]);
    expect(
      await model.listPossiblyInjectedBindingIds([other.id], { ...options, agentIds: [] }),
    ).toEqual([other.id]);
  });
});
