// @vitest-environment node
/**
 * Plays conversations of an agent with many documents on the previous engine and
 * on the Go engine: which documents an earlier request depends on, and what is
 * left of the history once the user may no longer read one of them.
 *
 * Runs like parity.integration.test.ts.
 */
import type { ContextReplaySnapshot } from '@lobechat/types';
import { eq, sql } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AgentDocumentModel, PolicyLoad } from '@/database/models/agentDocuments';
import { agentDocuments } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { redisService } from '@/server/services/redis';

import { agentId, now, rowsOf, type Scenario, type Stage, userId } from './flow.testHelper';
import { openPlayers, type Players } from './players.testHelper';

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
const first = 'The plan is to add six and seven.';

describe.skipIf(!redisUrl)('the documents that a request depends on', { timeout: 120_000 }, () => {
  let players: Players;
  let redis: Redis;

  beforeAll(async () => {
    redis = new Redis(redisUrl!);
    players = await openPlayers(database, redisUrl!, redis);
  }, 300_000);
  afterAll(() => players?.close());

  /** A higher number is more recent, and the prompt lists the most recent ones. */
  const seed = async (db: LobeChatDatabase) => {
    await db.execute(sql`
      INSERT INTO documents
        (id, file_type, filename, source, source_type, title, content, total_char_count,
          total_line_count, user_id)
      SELECT 'docs_flow_' || n, 'markdown', 'note-' || n || '.md', 'test://note-' || n, 'agent',
        'Note ' || n, 'The text of note ' || n, 10, 1, ${userId}
      FROM generate_series(0, ${many - 1}::int) n
    `);
    await db.execute(sql`
      INSERT INTO agent_documents
        (agent_id, document_id, policy_load, created_at, updated_at, user_id)
      SELECT ${agentId}, 'docs_flow_' || n, ${PolicyLoad.PROGRESSIVE}, ${now.toISOString()},
        ${now.toISOString()}::timestamptz + n * interval '1 second', ${userId}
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

  /** The model reads a note that is too old to be listed, and answers with it. */
  const reads = (index: number, act: (stage: Stage) => Promise<unknown>): Scenario => {
    const read = { args: { id: '' }, id: 'call_2', name: 'lobe-agent-documents____readDocument' };
    return {
      act,
      prepare: async (db) => {
        await seed(db);
        read.args.id = await bindingOf(db, index);
      },
      replies: [
        {
          calls: [
            {
              args: { identifiers: ['lobe-agent-documents'] },
              id: 'call_1',
              name: 'lobe-activator____activateTools',
            },
          ],
        },
        { calls: [read] },
        { text: first },
        { text: 'It is 13.' },
      ],
    };
  };
  const last = ({ requests }: { requests: { body: string }[] }) => requests.at(-1)!.body;

  it.each([
    ['a note that a tool showed', 3, false],
    ['a note that the prompt listed', many - 1, false],
    ['a note that the model never saw', 0, true],
  ])('the user loses access to %s', async (_name, lost, stays) => {
    const played = await players.compare(() =>
      reads(3, async (stage) => {
        await stage.until('done');
        await lose(stage.db, lost);
        await goOn(stage);
      }),
    );
    expect(played.requests[2].body).toContain('The text of note 3');
    expect(last(played).includes(first)).toBe(stays);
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
        await lose(db, lost);
        await goOn(stage);
        const { found } = await kept(db);
        seen(
          ids.map((id) => {
            const { injectedSourcesOnly, sourceIds } = found.get(id)!;
            return { injectedSourcesOnly, sources: sourceIds.length };
          }),
        );
        await goOn(stage);
      },
      prepare: seed,
      replies: [{ text: first }, { text: 'It is 13.' }, { text: 'Still 13.' }],
    });

    it.each([
      ['never saw', 0, true],
      ['saw', many - 1, false],
    ])('is shortened, and the user loses one that the model %s', async (_case, lost, stays) => {
      const seen: unknown[] = [];
      const played = await players.compare(() => long(lost, (snapshots) => seen.push(snapshots)));
      for (const { body } of played.requests.slice(1)) expect(body.includes(first)).toBe(stays);
      expect(seen[1]).toEqual(seen[0]);
      expect(seen[0]).toEqual([{ injectedSourcesOnly: true, sources: 100 }]);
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
