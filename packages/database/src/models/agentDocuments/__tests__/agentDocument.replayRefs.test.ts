// @vitest-environment node
import { sharedConversationDocumentAccessScope } from '@lobechat/types';
import { eq, inArray, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { getTestDB } from '../../../core/getTestDB';
import { agentDocuments, agents, documents, files, users } from '../../../schemas';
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
  await serverDB.execute(sql`
    INSERT INTO documents
      (id, file_type, filename, source, source_type, total_char_count, total_line_count, user_id)
    SELECT 'docs_bulk_' || n, 'markdown', 'bulk-' || n || '.md', 'test://bulk-' || n, 'agent', 1, 1,
      ${userId}
    FROM generate_series(0, ${count - 1}::int) n
  `);
  const { rows } = await serverDB.execute<{ id: string }>(sql`
    INSERT INTO agent_documents (agent_id, document_id, policy_load, user_id)
    SELECT ${agentId}, 'docs_bulk_' || n, ${PolicyLoad.PROGRESSIVE}, ${userId}
    FROM generate_series(0, ${count - 1}::int) n
    RETURNING id
  `);
  // Tables filled a moment ago have no statistics, and the planner guesses wrong without them.
  await serverDB.execute(sql`ANALYZE ${agentDocuments}`);
  await serverDB.execute(sql`ANALYZE ${documents}`);
  return rows.map(({ id }) => id);
};

const attachFile = async (fileId: string, documentId: string) => {
  await serverDB
    .insert(files)
    .values({ fileType: 'pdf', id: fileId, name: fileId, size: 1, url: fileId, userId })
    .onConflictDoNothing();
  await serverDB.update(documents).set({ fileId }).where(eq(documents.id, documentId));
};

/** Rows each statement of `run` read from the binding table, over every loop of its plan. */
const bindingRowsRead = async (run: () => Promise<unknown>) => {
  const statements: { params: unknown[]; sql: string }[] = [];
  const session = (serverDB as any).session;
  const prepare = session.prepareQuery;
  session.prepareQuery = function (query: { params: unknown[]; sql: string }, ...rest: any[]) {
    statements.push(query);
    return prepare.call(this, query, ...rest);
  };
  try {
    await run();
  } finally {
    session.prepareQuery = prepare;
  }

  const totals: number[] = [];
  for (const statement of statements) {
    const query = sql.join(
      statement.sql
        .split(/\$\d+/)
        .flatMap((part, index) =>
          index === 0 ? [sql.raw(part)] : [sql`${statement.params[index - 1]}`, sql.raw(part)],
        ),
    );
    const plan = await serverDB.execute(sql`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`);
    const nodes = [
      ...JSON.stringify(plan.rows).matchAll(/"Relation Name":"agent_documents"[^{}]*/g),
    ].map(([node]) => {
      const read = (key: string) => Number(node.match(new RegExp(`"${key}":([\\d.]+)`))?.[1] ?? 0);
      return (read('Actual Rows') + read('Rows Removed by Filter')) * read('Actual Loops');
    });
    expect(nodes.length).toBeGreaterThan(0);
    totals.push(nodes.reduce((sum, rows) => sum + rows, 0));
  }
  return totals;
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
    const read = await bindingRowsRead(() =>
      model.listUnreadableRefs(agentId, readable.slice(0, 5)),
    );
    expect(read).toEqual([expect.any(Number)]);
    expect(read[0]).toBeLessThanOrEqual(10);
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

describe('AgentDocumentModel.findBindingIdsByRefs', () => {
  it('finds the documents of the agent by binding, document and file id', async () => {
    const byBinding = await model.create(agentId, 'binding.md', 'x');
    const byDocument = await model.create(agentId, 'document.md', 'x');
    const [first, second] = [
      await model.create(agentId, 'file-1.md', 'x'),
      await model.create(agentId, 'file-2.md', 'x'),
    ];
    await attachFile('file_Shared', first.documentId);
    await attachFile('file_Shared', second.documentId);
    const other = await model.create(otherAgentId, 'other.md', 'x');

    const held = await model.findBindingIdsByRefs(agentId, [
      byBinding.id,
      byDocument.documentId,
      'file_Shared',
      other.id,
      other.documentId,
      missingId,
      'docs_LibraryPage',
      'file_Unknown',
      'anything',
    ]);

    expect(Object.keys(held).sort()).toEqual(
      [byBinding.id, byDocument.documentId, 'file_Shared'].sort(),
    );
    expect(held[byBinding.id]).toEqual([byBinding.id]);
    expect(held[byDocument.documentId]).toEqual([byDocument.id]);
    expect(held.file_Shared.toSorted()).toEqual([first.id, second.id].sort());
    expect(await model.findBindingIdsByRefs(agentId, [])).toEqual({});
    expect(
      await new AgentDocumentModel(serverDB, otherUserId).findBindingIdsByRefs(agentId, [
        byBinding.id,
      ]),
    ).toEqual({});
  });

  it('accepts more ids than a statement can have parameters', async () => {
    const mine = await model.create(agentId, 'mine.md', 'x');
    const ids = Array.from({ length: 70_000 }, (_, index) => `docs_none_${index}`);
    expect(await model.findBindingIdsByRefs(agentId, [...ids, mine.documentId])).toEqual({
      [mine.documentId]: [mine.id],
    });
  });

  it('still finds a document that is removed, unreadable or private, but no folder', async () => {
    const removed = await model.create(agentId, 'removed.md', 'x');
    await model.delete(removed.id);
    const noRead = await model.create(agentId, 'no-read.md', 'x');
    await removeAccess(noRead.id, AgentAccess.READ);
    const secret = await model.create(agentId, 'secret.md', 'x', {
      policy: { context: { audience: 'private' } },
    });
    const folder = await model.create(agentId, 'folder', '', { fileType: 'custom/folder' });
    const shared = new AgentDocumentModel(
      serverDB,
      userId,
      undefined,
      sharedConversationDocumentAccessScope,
    );

    expect(
      Object.keys(
        await shared.findBindingIdsByRefs(agentId, [removed.id, noRead.id, secret.id, folder.id]),
      ).sort(),
    ).toEqual([removed.id, noRead.id, secret.id].sort());
  });

  it('reads only the documents that match, not every document of the agent', async () => {
    const bindings = await seedProgressive(1500);
    await attachFile('file_Plan', 'docs_bulk_7');
    const read = await bindingRowsRead(() =>
      model.findBindingIdsByRefs(agentId, [bindings[0], 'docs_bulk_1', 'file_Plan']),
    );
    expect(read).toHaveLength(3);
    for (const rows of read) expect(rows).toBeLessThanOrEqual(10);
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

  it('leaves out a document created during the conversation and never changed', async () => {
    const created = await model.create(agentId, 'created.md', 'x');
    const edited = await model.create(agentId, 'edited.md', 'x');
    await serverDB
      .update(agentDocuments)
      .set({ updatedAt: new Date(Date.now() + 1000) })
      .where(eq(agentDocuments.id, edited.id));

    expect(await model.listPossiblyInjectedBindingIds([created.id, edited.id], options)).toEqual([
      edited.id,
    ]);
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

  it('keeps a document whose uploaded file was named', async () => {
    const [quoted, unseen] = [
      await model.create(agentId, 'quoted.md', 'x'),
      await model.create(agentId, 'unseen.md', 'x'),
    ];
    await attachFile('file_Quoted', quoted.documentId);
    await backdate([quoted.id, unseen.id]);

    expect(
      await model.listPossiblyInjectedBindingIds([quoted.id, unseen.id], {
        ...options,
        listedDocumentIds: ['file_Quoted'],
      }),
    ).toEqual([quoted.id]);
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
