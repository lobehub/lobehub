// @vitest-environment node
/**
 * Conversations that change between the two engines and back, with the Go engine running. What the
 * vendor receives and what is stored has to be the same as if the previous engine had run all of it.
 *
 * Runs like parity.integration.test.ts.
 */
import { isGoOperation } from '@lobechat/const/operationId';
import type { AgentHarness } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ThreadModel } from '@/database/models/thread';
import { agentOperations, threads, topics } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { MessageService } from '@/server/services/message';

import { switchTopicHarness } from '../harness';
import { agentId, operationsOf, rowsOf, type Stage, topicId, userId } from './flow.testHelper';
import { openPlayers, type Players } from './players.testHelper';
import { runShare } from './share.testHelper';

const { database, gate } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  // The stand-ins for the vendors listen on this machine.
  process.env.SSRF_ALLOW_PRIVATE_IP_ADDRESS = '1';
  process.env.REDIS_URL = process.env.AGENT_RUNTIME_INTEROP_REDIS_URL;
  process.env.REDIS_PREFIX = `switching-${process.pid}`;
  for (const name of ['ACCESS_KEY_ID', 'SECRET_ACCESS_KEY', 'BUCKET'])
    process.env[`S3_${name}`] = 'parity';
  process.env.S3_ENDPOINT = 'http://127.0.0.1:9';
  return {
    database: { current: undefined as unknown },
    gate: {
      rollout: { 'existing-topics': 0, 'new-topics': 0 },
      state: 'open' as 'closed' | 'open' | 'unreadable',
    },
  };
});
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => database.current,
  serverDB: undefined,
}));
vi.mock('@/business/server/agent-run/agentRuntimeAccess', () => ({
  agentRuntimeRollout: () => gate.rollout,
  isAgentRuntimeOpenForNewTopics: async () => gate.state === 'open',
  isAgentRuntimeSwitchUnreadable: () => gate.state === 'unreadable',
}));

const { AGENT_RUNTIME_INTEROP_REDIS_URL: redisUrl } = process.env;

describe.skipIf(!redisUrl)('conversations that are switched', { timeout: 270_000 }, () => {
  runShare();
  let db: LobeChatDatabase;
  let players: Players;
  let workerUrl: string;

  beforeAll(async () => {
    players = await openPlayers(database, redisUrl!, new Redis(redisUrl!));
    db = players.db;
    workerUrl = process.env.AGENT_RUNTIME_WORKER_URL!;
  }, 300_000);
  afterEach(() => {
    process.env.AGENT_RUNTIME_WORKER_URL = workerUrl;
    gate.state = 'open';
  });
  afterAll(() => players?.close());

  /** The engine is there and works on, but this server cannot reach it. */
  const cutOff = () => {
    process.env.AGENT_RUNTIME_WORKER_URL = 'http://127.0.0.1:9';
  };
  const reconnect = () => {
    process.env.AGENT_RUNTIME_WORKER_URL = workerUrl;
  };
  const switchTo = (engine: AgentHarness) =>
    switchTopicHarness(db, { actor: { by: userId, source: 'user' }, engine, topicId });
  const engines = async () =>
    (await operationsOf(db)).map(({ id, status }) => [isGoOperation(id) ? 'go' : 'ts', status]);
  const metadata = async () =>
    (await db.select().from(topics).where(eq(topics.id, topicId)))[0].metadata!;

  const headless = { userInterventionConfig: { approvalMode: 'headless' as const } };
  const asking = {
    userInterventionConfig: {
      allowList: ['lobe-activator/activateTools'],
      approvalMode: 'allow-list' as const,
    },
  };
  const waiting = ['waiting_for_human'];
  const look = (id: string) => ({ args: {}, id, name: 'builtin-skills____listSkills' });
  const say = ({ send }: Stage, prompt: string) =>
    send({ clientIds: players.newIds(), prompt, ...headless });
  const ended = async (operationId: string) =>
    vi.waitFor(
      async () => {
        const [run] = await db
          .select()
          .from(agentOperations)
          .where(eq(agentOperations.id, operationId));
        expect(run.status).toBe('done');
      },
      { interval: 100, timeout: 45_000 },
    );
  /** The worker wrote nothing after the conversation was taken from it. */
  const settle = async () => {
    const read = async () => [await rowsOf(db), await operationsOf(db), await metadata()];
    const before = await read();
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(await read()).toEqual(before);
  };

  describe('and rest', () => {
    it('read the same history on each engine, whatever happened on the other', async () => {
      await players.compare(() => {
        let threadId = '';
        const moves: AgentHarness[] = [];
        /** Only what is played on Go is switched. Each engine keeps the context it added, for an hour. */
        const move = async (stage: Stage, engine: AgentHarness) => {
          await stage.hourLater();
          if (stage.engine === 'legacy') return;
          await switchTo(engine);
          moves.push(engine);
        };
        const inThread = async ({ send }: Stage, prompt: string) =>
          ended(
            await send({
              appContext: { threadId, topicId },
              clientIds: players.newIds(),
              prompt,
              ...headless,
            }),
          );
        return {
          act: async (stage) => {
            await stage.until('done');
            const answer = (await rowsOf(db)).findLast(({ role }) => role === 'assistant')!;
            const thread = await new ThreadModel(db, userId).create({
              agentId,
              sourceMessageId: answer.id,
              title: 'A thread',
              topicId,
              type: 'continuation',
            });
            threadId = thread!.id;

            await move(stage, 'go-v1');
            await say(stage, 'And now?');
            await stage.until('done');
            await inThread(stage, 'About this answer.');

            await move(stage, 'legacy');
            const question = (await rowsOf(db)).find(({ content }) => content === 'And now?')!;
            await stage.send({
              parentMessageId: question.id,
              prompt: 'And now?',
              resume: true,
              ...headless,
            });
            await stage.until('done');
            await inThread(stage, 'More about it.');
            if (stage.engine === 'go-v1') {
              expect(await metadata()).not.toHaveProperty('turnBranch');
              const [left] = await db.select().from(threads).where(eq(threads.id, threadId));
              expect(left.metadata ?? {}).not.toHaveProperty('turnBranch');
            }

            await move(stage, 'go-v1');
            await say(stage, 'And then?');
            await stage.until('done');
            await inThread(stage, 'One more thing.');

            const service = new MessageService(db, userId);
            const { messageGroupId } = await service.createCompressionGroup(
              topicId,
              (await rowsOf(db)).filter(({ threadId }) => !threadId).map(({ id }) => id),
              { agentId, requireIdleBranch: stage.engine === 'go-v1', topicId },
            );
            await service.finalizeCompression(messageGroupId, 'They talked about skills.', {
              agentId,
              topicId,
            });
            await move(stage, 'legacy');
            await say(stage, 'What did we say?');
            await stage.until('done');
            await move(stage, 'go-v1');
            await say(stage, 'And at last?');
            await stage.until('done');

            if (stage.engine === 'go-v1')
              expect((await engines()).map(([engine]) => engine)).toEqual(
                'ts go go ts ts go go ts go'.split(' '),
              );
          },
          before: true as const,
          replies: [
            { calls: [look('call_1')], text: 'Let me look.' },
            { text: 'I can write.' },
            { calls: [look('call_2'), look('call_3')] },
            { text: 'Nothing.' },
            { text: 'In the thread.' },
            { calls: [look('call_4')] },
            { text: 'Something else.' },
            { calls: [look('call_5')], text: 'Again.' },
            { text: 'In the thread again.' },
            { calls: [look('call_6')] },
            { text: 'Still nothing.' },
            { text: 'In the thread at last.' },
            { calls: [look('call_7')] },
            { text: 'We talked about skills.' },
            { calls: [look('call_8')] },
            { text: 'The end.' },
          ],
        };
      });
    });

    it('leave Go while the emergency switch is closed, and only then', async () => {
      await players.play(
        {
          act: async (stage) => {
            for (const [state, prompt] of [
              ['closed', 'One'],
              ['unreadable', 'Two'],
              ['open', 'Three'],
              ['unreadable', 'Four'],
            ] as const) {
              await stage.until('done');
              gate.state = state;
              await say(stage, prompt);
            }
          },
          replies: ['0', '1', '2', '3', '4'].map((text) => ({ text })),
        },
        'go-v1',
      );
      expect((await engines()).map(([engine]) => engine)).toEqual(['go', 'ts', 'ts', 'go', 'go']);
      expect((await metadata()).harness).toBe('go-v1');
    });
  });

  describe('while a round is not over', () => {
    it('finish it on Go, answers included, and go on with the previous engine', async () => {
      await players.compare(() => ({
        act: async (stage) => {
          await stage.until(...waiting);
          if (stage.engine === 'go-v1')
            expect(await switchTo('legacy')).toMatchObject({ waitingFor: [stage.operationId] });
          const [{ messageId, toolCallId }] = await stage.waitingCalls();
          await stage.send({
            parentMessageId: messageId,
            resumeApproval: { decision: 'approved', parentMessageId: messageId, toolCallId },
            ...asking,
          });
          await stage.until('done');
          await stage.hourLater();
          await say(stage, 'And now?');
          await stage.until('done');
          if (stage.engine === 'go-v1')
            expect(await engines()).toEqual([
              ['go', 'done'],
              ['ts', 'done'],
            ]);
        },
        replies: [{ calls: [look('call_1')] }, { text: 'I can write.' }, { text: 'Nothing.' }],
        send: asking,
      }));
    });

    it('answer a message that waited for the round on the engine chosen since', async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      await players.play(
        {
          act: async (stage) => {
            await stage.vendorAsked(1);
            await players.queue('And now?', 'queue');
            await switchTo('legacy');
            resolve();
            await vi.waitFor(async () => expect(await engines()).toHaveLength(2), {
              interval: 100,
              timeout: 45_000,
            });
          },
          replies: [{ hold: promise, text: 'I can write.' }, { text: 'Nothing.' }],
        },
        'go-v1',
      );
      expect(await engines()).toEqual([
        ['go', 'done'],
        ['ts', 'done'],
      ]);
    });

    for (const [how, isCut] of [
      ['is there', false],
      ['cannot be reached', true],
    ] as const) {
      for (const act of ['stop', 'send'] as const)
        it(`${act} while a model answers and Go ${how}`, async () => {
          const { promise, resolve } = Promise.withResolvers<void>();
          await players.play(
            {
              act: async (stage) => {
                await stage.vendorAsked(1);
                await switchTo('legacy');
                if (isCut) cutOff();
                if (act === 'stop')
                  await stage.service.interruptTask({ operationId: stage.operationId, topicId });
                else await say(stage, 'And now?');
                await stage.until(act === 'stop' ? 'interrupted' : 'done');
                await new Promise((done) => setTimeout(done, 500));
                reconnect();
                resolve();
                await settle();
                if (act === 'send') return;
                await say(stage, 'And now?');
                await stage.until('done');
              },
              replies: [{ hold: promise, text: 'I can write.' }, { text: 'Nothing.' }],
            },
            'go-v1',
          );
          expect(await engines()).toEqual([
            ['go', 'interrupted'],
            ['ts', 'done'],
          ]);
          expect((await metadata()).runningOperation).toBeFalsy();
          expect(await metadata()).not.toHaveProperty('turnBranch');
        });

      it(`make room for a message while they wait for an answer and Go ${how}`, async () => {
        const { requests, stored } = await players.play(
          {
            act: async (stage) => {
              await stage.until(...waiting);
              gate.state = 'closed';
              if (isCut) cutOff();
              // As the page does it, which offers to stop the run that waits. Without the engine a
              // message is enough.
              await stage.send({
                clientIds: players.newIds(),
                prompt: 'Never mind.',
                ...(!isCut && { replacesOperationId: stage.operationId }),
                ...headless,
              });
              await stage.until('done');
              reconnect();
              await settle();
              gate.state = 'open';
              await say(stage, 'And now?');
              await stage.until('done');
            },
            replies: [{ calls: [look('call_1')] }, { text: 'Fine.' }, { text: 'Nothing.' }],
            send: asking,
          },
          'go-v1',
        );
        expect(requests).toHaveLength(3);
        expect(await engines()).toEqual([
          ['go', 'interrupted'],
          ['ts', 'done'],
          ['go', 'done'],
        ]);
        const [{ messages: rows }] = stored as [{ messages: { plugin?: any; role: string }[] }];
        expect(rows.find(({ role }) => role === 'tool')!.plugin.intervention.status).toBe(
          'aborted',
        );
      });
    }

    it('stop at a question without Go, which writes nothing once it is back', async () => {
      await players.play(
        {
          act: async (stage) => {
            await stage.until(...waiting);
            cutOff();
            const calls = await stage.waitingCalls();
            await stage.service.stopPendingApproval({
              batchId: calls[0].batchId,
              operationId: stage.operationId,
              toolMessageIds: calls.map(({ messageId }) => messageId),
              topicId,
            });
            await stage.until('interrupted');
            await new Promise((done) => setTimeout(done, 500));
            reconnect();
            await settle();
          },
          end: 'interrupted',
          replies: [{ calls: [look('call_1')] }],
          send: asking,
        },
        'go-v1',
      );
    });

    it('say that the engine cannot be reached when they stay on it', async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      await players.play(
        {
          act: async (stage) => {
            await stage.vendorAsked(1);
            cutOff();
            await expect(say(stage, 'And now?')).rejects.toMatchObject({
              cause: { data: { code: 'GoEngineRefused' } },
              code: 'SERVICE_UNAVAILABLE',
            });
            reconnect();
            resolve();
            await stage.until('done');
          },
          replies: [{ hold: promise, text: 'I can write.' }],
        },
        'go-v1',
      );
      expect(await engines()).toEqual([['go', 'done']]);
    });
  });
});
