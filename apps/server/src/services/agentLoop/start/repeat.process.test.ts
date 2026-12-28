// @vitest-environment node
import { type ChildProcess, fork } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isGoOperation } from '@lobechat/const/operationId';
import { eq } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { getTestDatabaseUrl, getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, messages, topics, users } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';

/**
 * Requests that are repeated by other processes, also after the first one was
 * killed. Needs a PostgreSQL, because PGlite lives in one process:
 *
 *   TEST_SERVER_DB=1 DATABASE_TEST_URL=postgres://… \
 *   AGENT_RUNTIME_INTEROP_REDIS_URL=redis://127.0.0.1:6379/11 vitest run …/repeat.process.test.ts
 */
const redisUrl = process.env.AGENT_RUNTIME_INTEROP_REDIS_URL;
const enabled = process.env.TEST_SERVER_DB === '1' && !!redisUrl;
const userId = 'user_repeat';
const agentId = 'agt_repeat';

describe.skipIf(!enabled)('a repeated command', { timeout: 60_000 }, () => {
  const root = fileURLToPath(new URL('../../../../../../', import.meta.url));
  const fixture = fileURLToPath(new URL('fixtures/sender.ts', import.meta.url));
  const prefix = `repeat-${process.pid}`;
  const running = new Set<ChildProcess>();
  let db: LobeChatDatabase;
  let redis: Redis;
  /** Loading one takes long, so the tests share them. */
  let servers: Awaited<ReturnType<typeof open>>[];

  const params = {
    agentId,
    clientCapabilities: ['go-v1'],
    commandId: 'command-1',
    interactiveStart: true,
    prompt: 'Hello',
    trigger: 'chat',
  };

  /** A server that is ready to get the command. */
  const open = async () => {
    const env: Record<string, string | undefined> = {
      ...process.env,
      DATABASE_DRIVER: 'node',
      DATABASE_URL: await getTestDatabaseUrl(),
      INTERNAL_RPC_PORT: '3314',
      INTERNAL_RPC_TOKENS: `agent-runtime=${'h'.repeat(32)}`,
      JWKS_KEY: 'configured',
      KEY_VAULTS_SECRET: 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=',
      AGENT_RUNTIME_DEPLOYMENT_ID: prefix,
      AGENT_RUNTIME_GATEWAY_URL: 'http://127.0.0.1:9',
      AGENT_RUNTIME_SERVICE_TOKEN: 's'.repeat(32),
      AGENT_RUNTIME_WORKER_URL: 'http://127.0.0.1:9',
      NODE_ENV: 'production',
      REDIS_PREFIX: prefix,
      REDIS_URL: redisUrl,
      S3_ACCESS_KEY_ID: 'unused',
      S3_BUCKET: 'unused',
      S3_ENDPOINT: 'http://127.0.0.1:9',
      S3_SECRET_ACCESS_KEY: 'unused',
    };
    delete env.VITEST;
    const child = fork(
      path.join(root, 'node_modules/vite-node/dist/cli.mjs'),
      ['--config', 'apps/server/viteNodeServer.config.ts', fixture],
      { cwd: root, env: env as NodeJS.ProcessEnv, silent: true },
    );
    running.add(child);
    let output = '';
    child.stdout!.on('data', (chunk) => (output += chunk));
    child.stderr!.on('data', (chunk) => (output += chunk));
    const exited = once(child, 'exit');
    const next = async () => {
      const [message] = await Promise.race([
        once(child, 'message'),
        exited.then(([code]) => {
          throw new Error(`The process exited with ${code}\n${output}`);
        }),
      ]);
      return message as { error?: string; operationId: string; topicId: string };
    };
    await next();
    return {
      kill: async () => {
        child.kill('SIGKILL');
        await exited;
      },
      send: async (stopAt?: 'after-commit' | 'before-commit', deploymentId: string = prefix) => {
        const answer = next();
        child.send({ deploymentId, params, stopAt, userId });
        const message = await answer;
        if (message.error) throw new Error(`${message.error}\n${output}`);
        return message;
      },
    };
  };
  const names = () => redis.keys(`*${prefix}*:name:*`);
  const operations = () =>
    db.select().from(agentOperations).where(eq(agentOperations.userId, userId));
  const stored = async () => ({
    messages: await db.$count(messages, eq(messages.userId, userId)),
    operations: await db.$count(agentOperations, eq(agentOperations.userId, userId)),
    topics: await db.$count(topics, eq(topics.userId, userId)),
  });
  const single = { messages: 2, operations: 1, topics: 1 };

  const clear = async () => {
    await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
    await db.delete(users).where(eq(users.id, userId));
    const keys = await redis.keys(`*${prefix}*`);
    if (keys.length) await redis.del(...keys);
  };
  beforeAll(async () => {
    db = await getTestDB();
    redis = new Redis(redisUrl!);
    servers = await Promise.all(Array.from({ length: 5 }, open));
  }, 300_000);
  beforeEach(async () => {
    await clear();
    await db.insert(users).values({ id: userId });
    await db.insert(agents).values({
      chatConfig: { newTopicHarness: 'go-v1' },
      id: agentId,
      model: 'gpt-4o',
      provider: 'openai',
      userId,
    });
  });
  afterEach(clear);
  afterAll(() => {
    for (const child of running) child.kill('SIGKILL');
    redis?.disconnect();
  });

  it('starts one turn when several processes get it at once', async () => {
    const answers = await Promise.all(servers.map(({ send }) => send()));
    expect(new Set(answers.map(({ operationId }) => operationId)).size).toBe(1);
    expect(await stored()).toEqual(single);
    expect(await names()).toEqual([]);
  });

  it('starts one turn when each of them has an ID of its own in mind', async () => {
    const answers = await Promise.all(
      servers.map(({ send }, index) => send(undefined, `${prefix}-${index}`)),
    );
    expect(new Set(answers.map(({ operationId }) => operationId)).size).toBe(1);
    expect(await stored()).toEqual(single);
  });

  it('takes the same ID after a process died before it stored the turn', async () => {
    const [first, second] = servers;
    await first.send('before-commit');
    const [name] = await names();
    const [at, topicId] = Object.values(JSON.parse((await redis.get(name))!) as object);
    expect(await redis.pttl(name)).toBeGreaterThan(0);
    await first.kill();
    expect(await stored()).toEqual({ messages: 0, operations: 0, topics: 0 });

    const { operationId } = await second.send();
    expect(operationId).toContain(`op_${at}_${agentId}_${topicId}_go_`);
    expect(await stored()).toEqual(single);
    expect(await names()).toEqual([]);
  });

  it('answers with the stored turn after a process died before it answered', async () => {
    const [, second, third, first] = servers;
    await first.send('after-commit');
    await first.kill();
    const [turn] = await operations();
    expect(isGoOperation(turn.id)).toBe(true);
    // Nothing but the database knows it: the name expired, and the turn is over.
    await redis.del(...(await names()));
    await db.update(agentOperations).set({ status: 'done' }).where(eq(agentOperations.id, turn.id));

    expect(await second.send()).toEqual({ operationId: turn.id, topicId: turn.topicId });
    expect(await third.send()).toEqual({ operationId: turn.id, topicId: turn.topicId });
    expect(await stored()).toEqual(single);
  });
});
