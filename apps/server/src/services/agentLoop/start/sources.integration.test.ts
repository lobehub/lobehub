// @vitest-environment node
/**
 * Plays conversations of an agent with many documents on the previous engine and
 * on the Go engine: which documents an earlier request depends on, and what is
 * left of the history once the user may no longer read one of them.
 *
 * Runs like parity.integration.test.ts.
 */
import type { ContextReplaySnapshot } from '@lobechat/types';
import { and, eq, sql } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AgentDocumentModel, PolicyLoad } from '@/database/models/agentDocuments';
import { agentDocuments, agents, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { redisService } from '@/server/services/redis';

import {
  agentId,
  leadGroup,
  now,
  operationsOf,
  rowsOf,
  type Scenario,
  type Stage,
  topicId,
  userId,
} from './flow.testHelper';
import { openPlayers, type Players } from './players.testHelper';
import type { Reply } from './vendor.testHelper';

const { database } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  // The stand-in for the vendors listens on this machine.
  process.env.SSRF_ALLOW_PRIVATE_IP_ADDRESS = '1';
  process.env.REDIS_URL = process.env.LOOP_INTEROP_REDIS_URL;
  process.env.REDIS_PREFIX = `sources-${process.pid}`;
  for (const name of ['ACCESS_KEY_ID', 'SECRET_ACCESS_KEY', 'BUCKET'])
    process.env[`S3_${name}`] = 'parity';
  process.env.S3_ENDPOINT = 'http://127.0.0.1:9';
  return { database: { current: undefined as unknown } };
});
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => database.current,
  serverDB: undefined,
}));

const { LOOP_INTEROP_REDIS_URL: redisUrl } = process.env;

/** More than the prompt lists, and more than a list from before may have. */
const many = 260;
const seededAt = new Date('2026-01-01T00:00:00Z');
const first = 'The plan is to add six and seven.';

describe.skipIf(!redisUrl)('the documents that a request depends on', { timeout: 120_000 }, () => {
  let players: Players;
  let redis: Redis;

  beforeAll(async () => {
    redis = new Redis(redisUrl!);
    players = await openPlayers(database, redisUrl!, redis);
  }, 300_000);
  afterAll(() => players?.close());

  /**
   * A higher number is more recent, and the prompt lists the most recent ones. It
   * names their IDs, so both engines get the same. All are older than the conversation.
   */
  const seed = async (db: LobeChatDatabase) => {
    await db.execute(sql`
      INSERT INTO documents
        (id, file_type, filename, source, source_type, title, content, total_char_count,
          total_line_count, user_id)
      SELECT 'docs_flow_' || n, 'markdown', 'note-' || n || '.md', 'test://note-' || n, 'agent',
        'Note ' || n, 'The text of note ' || n || ', which follows docs_flow_' || n + 2, 10, 1,
        ${userId}
      FROM generate_series(0, ${many - 1}::int) n
    `);
    await db.execute(sql`
      INSERT INTO agent_documents
        (id, agent_id, document_id, policy_load, created_at, updated_at, user_id)
      SELECT ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, ${agentId}, 'docs_flow_' || n, ${PolicyLoad.PROGRESSIVE}, ${seededAt.toISOString()},
        ${seededAt.toISOString()}::timestamptz + n * interval '1 second', ${userId}
      FROM generate_series(0, ${many - 1}::int) n
    `);
  };
  const bindingOf = async (db: LobeChatDatabase, index: number) => {
    const [row] = await db
      .select({ id: agentDocuments.id })
      .from(agentDocuments)
      .where(eq(agentDocuments.documentId, `docs_flow_${index}`));
    return row.id;
  };
  const lose = async (db: LobeChatDatabase, index: number) => {
    await db
      .update(agentDocuments)
      .set({ accessSelf: 0 })
      .where(eq(agentDocuments.id, await bindingOf(db, index)));
  };
  const losses = [
    ['the user may not read any more', lose],
    [
      'was deleted for good',
      async (db: LobeChatDatabase, index: number) => {
        await db.delete(agentDocuments).where(eq(agentDocuments.id, await bindingOf(db, index)));
      },
    ],
    [
      'was removed from the agent',
      async (db: LobeChatDatabase, index: number) => {
        await new AgentDocumentModel(db, userId).delete(await bindingOf(db, index));
      },
    ],
  ] as const;
  /**
   * The next question starts with a new list of documents. While the cache of the
   * vendor may still hold the old one, a note tells what became of it instead.
   */
  const waitADay = (db: LobeChatDatabase) =>
    db.update(messages).set({ createdAt: sql`${messages.createdAt} - interval '1 day'` });
  const goOn = async ({ send, until }: Stage) => {
    await send({
      clientIds: players.newIds(),
      prompt: 'And now?',
      userInterventionConfig: { approvalMode: 'headless' },
    });
    await until('done');
  };

  /** What the engine that is played keeps of each request. */
  const kept = async (db: LobeChatDatabase) => {
    const ids = (await rowsOf(db)).map(({ id }) => id);
    const { snapshots } = await redisService.contextReplay.getMany(userId, ids);
    const keys = await redis.keys(`loop:context:*:${userId}:*`);
    const found = new Map<string, ContextReplaySnapshot>(
      Object.values(snapshots).map((snapshot) => [snapshot.invocationId, snapshot]),
    );
    const keyOf = new Map<string, string>();
    for (const key of keys) {
      const snapshot = JSON.parse((await redis.get(key))!) as ContextReplaySnapshot;
      if (!ids.includes(snapshot.invocationId)) continue;
      keyOf.set(snapshot.invocationId, key);
      found.set(snapshot.invocationId, snapshot);
    }
    return { found, keyOf };
  };
  /** Makes what is kept what it was when every document of the agent was a source. */
  const lengthen = async (db: LobeChatDatabase) => {
    const rows = await db
      .select({ id: agentDocuments.id })
      .from(agentDocuments)
      .where(eq(agentDocuments.agentId, agentId));
    const every = rows.map(({ id }) => `document:${id}`);
    const { found, keyOf } = await kept(db);
    expect(found.size).toBeGreaterThan(0);
    for (const [id, { injectedSourcesOnly, ...snapshot }] of found) {
      expect(injectedSourcesOnly).toBe(true);
      const long = {
        ...snapshot,
        changes: snapshot.changes.map((change) => ({
          ...change,
          sourceIds: change.key.startsWith('AgentDocument') ? every : change.sourceIds,
        })),
        sourceIds: [...new Set([...snapshot.sourceIds, ...every])],
      };
      const key = keyOf.get(id);
      if (key) await redis.set(key, JSON.stringify(long), 'KEEPTTL');
      else await redisService.contextReplay.replace(userId, [long]);
    }
    return [...found.keys()];
  };

  /** The model reads a note that is too old to be listed. */
  const reading = (index: number, ...replies: Reply[]) => {
    const read = {
      // As XML, each paragraph gets a random ID.
      args: { format: 'markdown', id: '' },
      id: 'call_2',
      name: 'lobe-agent-documents____readDocument',
    };
    const activated = { identifiers: ['lobe-agent-documents'] };
    return {
      prepare: async (db: LobeChatDatabase) => {
        await seed(db);
        read.args.id = await bindingOf(db, index);
      },
      replies: [
        { calls: [{ args: activated, id: 'call_1', name: 'lobe-activator____activateTools' }] },
        { calls: [read] },
        ...replies,
      ] as Reply[],
    };
  };
  const look = (id: string) => ({ args: {}, id, name: 'builtin-skills____listSkills' });
  const last = ({ requests }: { requests: { body: string }[] }) => requests.at(-1)!.body;

  it.each([
    ['that a tool showed', 3, false, false],
    // Only in the text of the other.
    ['that a tool result named', 5, false, false],
    ['that the prompt listed', many - 1, false, false],
    ['that the model never saw', 0, true, true],
    // The note about the changes would name it.
    ['that the model never saw, right after the answer', 0, false, true],
  ])('goes on after the user lost a note %s', async (_name, lost, later, unseen) => {
    const played = await players.compare(() => ({
      ...reading(3, { text: first }, { text: 'It is 13.' }),
      act: async (stage) => {
        await stage.until('done');
        const { found } = await kept(stage.db);
        const sources = new Set([...found.values()].flatMap(({ sourceIds }) => sourceIds));
        expect(sources).toContain(`document:${await bindingOf(stage.db, 5)}`);
        expect(sources.has(`document:${await bindingOf(stage.db, lost)}`)).toBe(!unseen);
        await lose(stage.db, lost);
        if (later) await waitADay(stage.db);
        await goOn(stage);
      },
    }));
    expect(played.requests[2].body).toContain('The text of note 3');
    expect(last(played).includes(first)).toBe(later);
  });

  describe.each(losses)('a note that %s', (_name, lose) => {
    it.each([
      ['read', 3],
      ['found the name of', 5],
    ])('while a run works that %s it', async (_how, lost) => {
      const played = await players.compare(() => {
        let db: LobeChatDatabase;
        const { prepare, replies } = reading(
          3,
          // It has seen the note when it asks for this, and its next answer has not.
          { calls: [look('call_3')], meanwhile: () => lose(db, lost), text: first },
          { calls: [look('call_4')] },
          { text: 'It is 13.' },
        );
        return {
          prepare: (of) => prepare((db = of)),
          replies,
        };
      });
      expect(played.requests).toHaveLength(5);
      expect(played.requests[2].body).toContain('The text of note 3');
    });

    it('before the next question', async () => {
      await players.compare(() => ({
        ...reading(3, { text: first }, { text: 'It is 13.' }),
        act: async (stage) => {
          await stage.until('done');
          await lose(stage.db, 3);
          await goOn(stage);
        },
      }));
    });
  });

  it('a note of the agent before, which the next one of the group does not hold', async () => {
    const member = 'agt_flow_member';
    const groupId = 'cg_flow_sources';
    const played = await players.compare(() => {
      let db: LobeChatDatabase;
      const { prepare, replies } = reading(
        3,
        {
          calls: [
            {
              args: { agentId: member, instruction: 'Add them.' },
              id: 'call_3',
              name: 'builtin-group-management____speak',
            },
          ],
        },
        { text: 'The end.' },
      );
      const script: Record<string, Reply[]> = {
        // The other agent loses its note while this one works with what it said.
        MEMBER: [
          { calls: [look('call_4')], meanwhile: () => lose(db, 3), text: 'I look.' },
          { text: 'It is 13.' },
        ],
        SUPERVISOR: replies,
      };
      const speakerOf = (body: string) => (body.includes('ROLE_MEMBER') ? 'MEMBER' : 'SUPERVISOR');
      return {
        act: async ({ db }) => {
          await vi.waitFor(
            async () => {
              const runs = await operationsOf(db);
              expect(runs.length).toBeGreaterThan(1);
              expect(runs.every(({ status }) => status === 'done')).toBe(true);
              expect((await rowsOf(db)).map(({ content }) => content)).toContain('The end.');
            },
            { interval: 100, timeout: 45_000 },
          );
          const { found } = await kept(db);
          const answers = (await rowsOf(db)).filter(({ agentId }) => agentId === member);
          const own = answers.flatMap(({ id }) => found.get(id)?.sourceIds ?? []);
          expect(own.filter((id) => id.startsWith('document:'))).toEqual([]);
        },
        agent: { systemRole: 'ROLE_SUPERVISOR' },
        prepare: async (of) => {
          db = of;
          await prepare(db);
          await leadGroup(db, groupId, [member]);
          await db
            .update(agents)
            .set({ chatConfig: { enableAgentMode: true }, systemRole: 'ROLE_MEMBER' })
            .where(and(eq(agents.id, member), eq(agents.userId, userId)));
        },
        replies: [],
        replyTo: (body) => script[speakerOf(body)].shift(),
        send: { appContext: { groupId, orchestrationRole: 'supervisor', topicId } as never },
        speakerOf,
      };
    });
    const asked = played.requests.filter(({ body }) => body.includes('ROLE_MEMBER'));
    expect(asked).toHaveLength(2);
    for (const { body } of asked) expect(body).toContain('The text of note 3');
  });

  describe.each([
    ['of the engine that goes on', false],
    ['of the previous engine', true],
  ])('a snapshot %s that lists every document', (_name, before) => {
    const long = (lost: number, seen: (snapshots: unknown[]) => void): Scenario => ({
      ...(before && { before: true as const }),
      act: async (stage) => {
        const { db, moveTopic, until } = stage;
        await until('done');
        const ids = await lengthen(db);
        await moveTopic();
        await goOn(stage);
        const { found } = await kept(db);
        seen(
          ids.map((id) => {
            const { injectedSourcesOnly, sourceIds } = found.get(id)!;
            const documents = sourceIds.filter((source) => source.startsWith('document:'));
            return { documents: documents.length, injectedSourcesOnly };
          }),
        );
        await lose(db, lost);
        await waitADay(db);
        await goOn(stage);
      },
      prepare: seed,
      replies: [{ text: first }, { text: 'It is 13.' }, { text: 'Still 13.' }],
    });

    it.each([
      ['never saw', 0, true],
      ['saw', many - 1, false],
    ])('is shortened before the user loses one that the model %s', async (_case, lost, stays) => {
      const seen: unknown[] = [];
      const played = await players.compare(() => long(lost, (snapshots) => seen.push(snapshots)));
      expect(seen[1]).toEqual(seen[0]);
      expect(seen[0]).toEqual([{ documents: 100, injectedSourcesOnly: true }]);
      expect(played.requests).toHaveLength(3);
      expect(played.requests[1].body).toContain(first);
      expect(last(played).includes(first)).toBe(stays);
    });
  });

  it('a document that was always in the prompt', async () => {
    const played = await players.compare(() => {
      let rules = '';
      return {
        act: async (stage) => {
          await stage.until('done');
          await stage.db
            .update(agentDocuments)
            .set({ accessSelf: 0 })
            .where(eq(agentDocuments.id, rules));
          await goOn(stage);
        },
        prepare: async (db) => {
          await seed(db);
          const document = await new AgentDocumentModel(db, userId).create(
            agentId,
            'rules.md',
            'Be brief.',
            { createdAt: now, policyLoad: PolicyLoad.ALWAYS, updatedAt: now },
          );
          rules = document.id;
        },
        replies: [{ text: first }, { text: 'It is 13.' }],
      };
    });
    expect(played.requests[0].body).toContain('Be brief.');
    expect(last(played)).not.toContain('Be brief.');
    expect(last(played)).not.toContain(first);
  });
});
