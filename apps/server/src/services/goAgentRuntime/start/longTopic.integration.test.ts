// @vitest-environment node
/**
 * The first request of a turn in a long topic, each answer of which has a
 * snapshot, on the previous engine and on the Go engine. It also measures how
 * long Go takes until it asks the model, with the first request built by LobeHub
 * Server and by itself. `AGENT_RUNTIME_LONG_TOPIC` is the number of answers, up
 * to 690, and the times are in the folder that `AGENT_RUNTIME_INTEROP_DUMP` names.
 *
 * Runs like parity.integration.test.ts.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import type { ContextReplaySnapshot } from '@lobechat/types';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { redisService } from '@/server/services/redis';

import * as client from '../turn/client';
import { agentId, now, rowsOf, type Scenario, topicId, userId } from './flow.testHelper';
import { openPlayers, type Players } from './players.testHelper';
import { runShare } from './share.testHelper';

const { database } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  // The stand-in for the vendors listens on this machine.
  process.env.SSRF_ALLOW_PRIVATE_IP_ADDRESS = '1';
  process.env.REDIS_URL = process.env.AGENT_RUNTIME_INTEROP_REDIS_URL;
  process.env.REDIS_PREFIX = `long-${process.pid}`;
  for (const name of ['ACCESS_KEY_ID', 'SECRET_ACCESS_KEY', 'BUCKET'])
    process.env[`S3_${name}`] = 'parity';
  process.env.S3_ENDPOINT = 'http://127.0.0.1:9';
  return { database: { current: undefined as unknown } };
});
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => database.current,
  serverDB: undefined,
}));

const { AGENT_RUNTIME_INTEROP_REDIS_URL: redisUrl } = process.env;
/** A model that has room for all of them. */
const roomy = 'gpt-4.1';
/** More than one question to Go for snapshots has room for. */
const answers = Number(process.env.AGENT_RUNTIME_LONG_TOPIC ?? 150);

describe.skipIf(!redisUrl)('a long topic', { timeout: 270_000 }, () => {
  runShare();
  let players: Players;
  let redis: Redis;

  beforeAll(async () => {
    redis = new Redis(redisUrl!);
    players = await openPlayers(database, redisUrl!, redis);
  }, 300_000);
  afterAll(() => players?.close());

  /** Answers have the same IDs in every run, and only the first one may find no snapshots. */
  const forget = async () => {
    const left = await redis.keys(`agent:context:*:${userId}:*`);
    if (left.length > 0) await redis.del(...left);
    for (let index = 0; index < count; index++)
      await redisService.contextReplay.discard(userId, old(index));
  };
  const old = (index: number) => `msg_long_${index}`;
  const round = [
    'user',
    'calling',
    'tool',
    'calling',
    'tool',
    'assistant',
    'assistant',
    'assistant',
    'assistant',
    'assistant',
  ];
  /** Most of the rows are answers, because the engines read the latest 1000 rows. */
  const count = Math.ceil((answers / 7) * round.length);
  const seed = async (db: LobeChatDatabase) => {
    await forget();
    const callOf = (index: number) => ({
      apiName: 'listSkills',
      arguments: '{}',
      id: `call_long_${index}`,
      identifier: 'builtin-skills',
      type: 'builtin' as const,
    });
    const indexes = Array.from({ length: count }, (_, index) => index);
    const kindOf = (index: number) => round[index % round.length];
    await db.insert(messages).values(
      indexes.map((index) => {
        const kind = kindOf(index);
        const time = new Date(now.getTime() - (count - index + 1) * 1000);
        return {
          agentId,
          content: `Text ${index}. ${'It goes on for a while. '.repeat(20)}`,
          createdAt: time,
          id: old(index),
          parentId: index > 0 ? old(index - 1) : undefined,
          role: kind === 'calling' ? 'assistant' : kind,
          tools: kind === 'calling' ? [callOf(index)] : undefined,
          topicId,
          updatedAt: time,
          userId,
        };
      }),
    );
    await db.insert(messagePlugins).values(
      indexes
        .filter((index) => kindOf(index) === 'tool')
        .map((index) => {
          const call = callOf(index - 1);
          return { ...call, id: old(index), toolCallId: call.id, userId };
        }),
    );
  };

  /** Gives every old answer the snapshot of the only one that this run made. */
  const remember = async (db: LobeChatDatabase, ofGo: (index: number) => boolean) => {
    const rows = (await rowsOf(db)).filter(({ role }) => role === 'assistant');
    const own = rows.at(-1)!.id;
    const keys = await redis.keys(`agent:context:*:${userId}:${own}`);
    const { snapshots } = await redisService.contextReplay.getMany(userId, [own]);
    const text = keys[0] && (await redis.get(keys[0]));
    const snapshot: ContextReplaySnapshot = text ? JSON.parse(text) : snapshots[own];
    expect(snapshot.injectedSourcesOnly).toBe(true);
    for (const [index, { id }] of rows.slice(0, -1).entries()) {
      // The first request of a topic adds everything, and later ones only what changed.
      const added = index % 20 === 0 ? snapshot.changes.slice(0, 1) : [];
      const copy = { ...snapshot, changes: added, invocationId: id };
      if (keys[0] && ofGo(index))
        await redis.set(keys[0].replace(own, id), JSON.stringify(copy), 'EX', 3600);
      else await redisService.contextReplay.commit(userId, copy);
    }
    return snapshot;
  };

  const goesOn = (ofGo: (index: number) => boolean, asked: () => void): Scenario => ({
    agent: { model: roomy },
    act: async ({ db, send, until, vendorAsked }) => {
      await until('done');
      await remember(db, ofGo);
      asked();
      await send({
        clientIds: players.newIds(),
        prompt: 'And now?',
        userInterventionConfig: { approvalMode: 'headless' },
      });
      await vendorAsked(2);
      asked();
      await until('done');
    },
    prepare: seed,
    replies: [{ text: 'The first answer.' }, { text: 'The second answer.' }],
  });

  it.each([
    ['of Go', () => true],
    ['of both engines', (index: number) => index % 2 === 0],
  ])('has snapshots %s', async (name, ofGo) => {
    const at: number[] = [];
    players.handedOver.length = 0;
    const { requests } = await players.compare(() =>
      goesOn(ofGo, () => at.push(performance.now())),
    );
    expect(requests).toHaveLength(2);
    expect(requests[1].body).toContain('The first answer.');
    expect(requests[1].body).toContain('Text 0. ');

    const [, host, , engine] = players.handedOver;
    const took = (play: number) => Math.round(at[play * 2 + 1] - at[play * 2]);
    const { AGENT_RUNTIME_INTEROP_DUMP: dump } = process.env;
    if (dump) {
      const askedAfterMs = { engine: took(2), host: took(1), legacy: took(0) };
      const measured = JSON.stringify({ answers, askedAfterMs, engine, host }, null, 1);
      writeFileSync(path.join(dump, `long-topic-${name.replaceAll(' ', '-')}.json`), measured);
    }
    // What Go has stays where it is.
    expect(engine.bytes).toBeLessThan(host.bytes as number);
  });

  it('is asked the same when the turn waits before it runs', async () => {
    const { turnClient } = client;
    await players.compare(() => ({
      act: async ({ send, until }) => {
        await until('done');
        const waiting = vi.spyOn(client, 'turnClient').mockImplementation((deployment) => {
          const own = turnClient(deployment);
          return {
            ...own,
            start: async (...args) => {
              await new Promise((resolve) => setTimeout(resolve, 3000));
              return own.start(...args);
            },
          };
        });
        await send({
          clientIds: players.newIds(),
          prompt: 'And now?',
          userInterventionConfig: { approvalMode: 'headless' },
        });
        await until('done');
        waiting.mockRestore();
      },
      agent: { model: roomy, systemRole: 'It is {{weekday}}, {{date}}.' },
      prepare: seed,
      replies: [{ text: 'The first answer.' }, { text: 'The second answer.' }],
    }));
  });
});
