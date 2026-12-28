// @vitest-environment node
/**
 * Conversations of the Go engine on a server that loses it: the previous engine
 * takes them over, and asks the vendor the same as if it had run them from the
 * start. The worker stays alive here, as during a deployment, and must not write
 * into what was taken from it.
 *
 * Runs like parity.integration.test.ts.
 */
import { isGoOperation } from '@lobechat/const/operationId';
import { and, eq } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  agentOperations,
  messages,
  topics,
  userConnectors,
  userConnectorTools,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { appendBoundFollowUp } from '@/server/services/aiAgent/steerQueue/append';
import { queueFollowUp } from '@/server/services/aiAgent/steerQueue/followUps';
import { MessageService } from '@/server/services/message';
import type * as SkillAuthoring from '@/server/services/skillRegistry/skillAuthoring';

import {
  agentId,
  operationsOf,
  rowsOf,
  type Scenario,
  type Stage,
  storedIn,
  topicId,
  userId,
} from './flow.testHelper';
import { openPlayers, type Players, scope } from './players.testHelper';
import { bodyOf, listen } from './vendor.testHelper';

const { atWork, database } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  // The stand-ins for the vendors listen on this machine.
  process.env.SSRF_ALLOW_PRIVATE_IP_ADDRESS = '1';
  process.env.REDIS_URL = process.env.AGENT_RUNTIME_INTEROP_REDIS_URL;
  process.env.REDIS_PREFIX = `without-go-${process.pid}`;
  for (const name of ['ACCESS_KEY_ID', 'SECRET_ACCESS_KEY', 'BUCKET'])
    process.env[`S3_${name}`] = 'parity';
  process.env.S3_ENDPOINT = 'http://127.0.0.1:9';
  return {
    /** Waits in the middle of the tool that lists the skills. */
    atWork: { current: undefined as (() => Promise<void>) | undefined },
    database: { current: undefined as unknown },
  };
});
vi.mock('@/server/services/skillRegistry/skillAuthoring', async (original) => {
  const module = await original<typeof SkillAuthoring>();
  return {
    ...module,
    createSkillAuthoringService: (
      ...args: Parameters<typeof module.createSkillAuthoringService>
    ) => {
      const service = module.createSkillAuthoringService(...args);
      return {
        ...service,
        listSkills: async (params: Parameters<typeof service.listSkills>[0]) => {
          await atWork.current?.();
          return service.listSkills(params);
        },
      };
    },
  };
});
vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: async () => database.current,
  serverDB: undefined,
}));

const { AGENT_RUNTIME_INTEROP_REDIS_URL: redisUrl } = process.env;

/** An MCP server with one tool. */
const openConnector = () =>
  listen(async (request, response) => {
    if (request.method !== 'POST') return response.writeHead(405).end();
    const { id, method } = JSON.parse((await bodyOf(request)).toString());
    if (id === undefined) return response.writeHead(202).end();
    const results: Record<string, unknown> = {
      'initialize': {
        capabilities: { tools: {} },
        protocolVersion: '2025-06-18',
        serverInfo: { name: 'notes', version: '1' },
      },
      'tools/call': { content: [{ text: 'A note about words.', type: 'text' }] },
      'tools/list': {
        tools: [{ description: 'Finds notes', inputSchema: { type: 'object' }, name: 'find' }],
      },
    };
    response
      .writeHead(200, { 'content-type': 'application/json' })
      .end(JSON.stringify({ id, jsonrpc: '2.0', result: results[method] ?? {} }));
  });

describe.skipIf(!redisUrl)('conversations of a lost Go engine', { timeout: 120_000 }, () => {
  let connector: Awaited<ReturnType<typeof openConnector>>;
  let db: LobeChatDatabase;
  let players: Players;
  let workerUrl: string;

  beforeAll(async () => {
    connector = await openConnector();
    players = await openPlayers(database, redisUrl!, new Redis(redisUrl!));
    db = players.db;
    workerUrl = process.env.AGENT_RUNTIME_WORKER_URL!;
  }, 300_000);

  afterEach(() => {
    process.env.AGENT_RUNTIME_WORKER_URL = workerUrl;
    atWork.current = undefined;
  });
  afterAll(() => {
    connector?.close();
    players?.close();
  });

  const loseGo = ({ engine }: Pick<Stage, 'engine'>) => {
    if (engine === 'go-v1') delete process.env.AGENT_RUNTIME_WORKER_URL;
  };
  const engines = async () =>
    (await operationsOf(db)).map(({ id, status }) => [isGoOperation(id) ? 'go' : 'ts', status]);
  const metadata = async () =>
    (await db.select().from(topics).where(eq(topics.id, topicId)))[0].metadata!;

  const look = (id: string) => ({ args: {}, id, name: 'builtin-skills____listSkills' });
  const headless = { userInterventionConfig: { approvalMode: 'headless' as const } };
  const asking = {
    userInterventionConfig: {
      allowList: ['lobe-activator/activateTools'],
      approvalMode: 'allow-list' as const,
    },
  };
  const waiting = ['waiting_for_human'];
  /** The first answer of a model that wants the connector. It needs no approval here. */
  const activate = {
    calls: [
      {
        args: { identifiers: ['notes'] },
        id: 'call_0',
        name: 'lobe-activator____activateTools',
      },
    ],
  };
  const say = ({ send }: Stage, prompt: string) =>
    send({ clientIds: players.newIds(), prompt, ...headless });

  const connect = async (db: LobeChatDatabase, permission: 'auto' | 'needs_approval') => {
    const [row] = await db
      .insert(userConnectors)
      .values({
        identifier: 'notes',
        mcpConnectionType: 'http',
        mcpServerUrl: `${connector.url}/mcp`,
        name: 'Notes',
        sourceType: 'custom',
        status: 'connected',
        userId,
      })
      .returning();
    await db.insert(userConnectorTools).values({
      crudType: 'read',
      description: 'Finds notes',
      inputSchema: { properties: {}, type: 'object' },
      permission,
      toolName: 'find',
      userConnectorId: row.id,
      userId,
    });
  };
  const withConnector = (permission: 'auto' | 'needs_approval'): Partial<Scenario> => ({
    agent: { plugins: ['notes'] },
    prepare: (db) => connect(db, permission),
    // Until when a connector may ask is counted from the call itself.
    read: async (db) =>
      JSON.parse(
        JSON.stringify(await storedIn(db)).replaceAll(/"mcpInvocationDeadline":\d+,?/g, ''),
      ),
  });
  const find = (id: string) => ({ args: {}, id, name: 'notes____find' });

  describe('that rest', () => {
    it('go on with their tools and connectors, and back on Go later', async () => {
      await players.compare(() => ({
        ...withConnector('auto'),
        // Only the previous engine keeps who may answer the questions of a connector there.
        read: async (db) =>
          JSON.parse(
            JSON.stringify(await storedIn(db)).replaceAll(
              /,"mcpInvocation(?:Deadline":\d+|OperationId":"\w+")/g,
              '',
            ),
          ),
        act: async (stage) => {
          await stage.until('done');
          // Each engine keeps the context it added for itself, for an hour at most.
          await stage.hourLater();
          loseGo(stage);
          await say(stage, 'And now?');
          await stage.until('done');
          if (stage.engine === 'go-v1') {
            expect(await engines()).toEqual([
              ['go', 'done'],
              ['ts', 'done'],
            ]);
            const left = await metadata();
            expect(left.harness).toBe('go-v1');
            expect(left).not.toHaveProperty('loopBranch');
          }
          process.env.AGENT_RUNTIME_WORKER_URL = workerUrl;
          await say(stage, 'And then?');
          await stage.until('done');
          if (stage.engine === 'go-v1')
            expect((await engines()).map(([engine]) => engine)).toEqual(['go', 'ts', 'go']);
        },
        replies: [
          activate,
          { calls: [look('call_1'), find('call_2')], text: 'Let me look.' },
          { text: 'I can write.' },
          { calls: [find('call_3')] },
          { text: 'Nothing.' },
          { calls: [find('call_4'), look('call_5')] },
          { text: 'Still nothing.' },
        ],
      }));
    });

    it('go on after they were compacted', async () => {
      await players.compare(() => ({
        act: async (stage) => {
          await stage.until('done');
          const service = new MessageService(db, userId);
          const { messageGroupId } = await service.createCompressionGroup(
            topicId,
            (await rowsOf(db)).map(({ id }) => id),
            { agentId, requireIdleBranch: stage.engine === 'go-v1', topicId },
          );
          loseGo(stage);
          await service.finalizeCompression(messageGroupId, 'They talked about skills.', {
            agentId,
            topicId,
          });
          await say(stage, 'And now?');
          await stage.until('done');
        },
        replies: [{ calls: [look('call_1')] }, { text: 'I can write.' }, { text: 'Nothing.' }],
      }));
    });

    it('go on after Go summarized them', async () => {
      await players.compare(() => ({
        act: async (stage) => {
          await stage.until('done');
          // Each engine keeps the context it added for itself, for an hour at most.
          await stage.hourLater();
          loseGo(stage);
          await say(stage, 'And now?');
          await stage.until('done');
        },
        prepare: async (db) => {
          const at = Date.parse('2026-03-04T04:00:00Z');
          for (let index = 0; index < 12; index++)
            await db.insert(messages).values({
              agentId,
              content: `Part ${index}. ${'Some words that fill the window. '.repeat(1500)}`,
              createdAt: new Date(at + index * 1000),
              id: `msg_old_${index}`,
              parentId: index ? `msg_old_${index - 1}` : null,
              role: index % 2 ? 'assistant' : 'user',
              topicId,
              updatedAt: new Date(at + index * 1000),
              userId,
            });
        },
        replies: [{ text: 'They talked about words.' }, { text: 'I can write.' }, { text: 'No.' }],
      }));
    });
  });

  describe('that wait for a decision', () => {
    for (const [what, call, more] of [
      ['a tool', look, {}],
      ['a connector', find, 'connector'],
    ] as const)
      for (const decision of ['approved', 'rejected_continue', 'rejected'] as const)
        it(`take the answer ${decision} for ${what}`, async () => {
          await players.compare(() => ({
            ...(more === 'connector' && withConnector('needs_approval')),
            act: async (stage) => {
              const { engine, send, until, waitingCalls } = stage;
              await until(...waiting);
              await stage.hourLater();
              loseGo(stage);
              const [{ messageId, toolCallId }] = await waitingCalls();
              await send({
                parentMessageId: messageId,
                resumeApproval: { decision, parentMessageId: messageId, toolCallId },
                ...asking,
              });
              if (engine === 'go-v1') expect((await engines())[0]).toEqual(['go', 'done']);
            },
            replies: [
              ...(more === 'connector' ? [activate] : []),
              { calls: [call('call_1')], text: 'Let me look.' },
              { text: 'I can write.' },
            ],
            send: asking,
          }));
        });

    it('take the answers to several calls at once', async () => {
      await players.compare(() => ({
        act: async (stage) => {
          const { send, until, waitingCalls } = stage;
          await until(...waiting);
          await stage.hourLater();
          loseGo(stage);
          const calls = await waitingCalls();
          await send({
            parentMessageId: calls[0].messageId,
            resumeApprovals: calls.map(({ messageId, toolCallId }) => ({
              decision: toolCallId === 'call_1' ? 'approved' : 'rejected_continue',
              parentMessageId: messageId,
              toolCallId,
            })),
            ...asking,
          });
        },
        replies: [{ calls: [look('call_1'), look('call_2')] }, { text: 'I can write.' }],
        send: asking,
      }));
    });

    it('end when their user stops them', async () => {
      await players.compare(() => ({
        act: async (stage) => {
          const { operationId, service, until, waitingCalls } = stage;
          await until(...waiting);
          await stage.hourLater();
          loseGo(stage);
          const calls = await waitingCalls();
          await service.stopPendingApproval({
            batchId: calls[0].batchId,
            operationId,
            toolMessageIds: calls.map(({ messageId }) => messageId),
            topicId,
          });
        },
        end: 'interrupted',
        replies: [{ calls: [look('call_1')] }],
        send: asking,
      }));
    });

    it('make room for another message', async () => {
      const { requests, stored } = await players.play(
        {
          act: async (stage) => {
            await stage.until(...waiting);
            loseGo(stage);
            await say(stage, 'Never mind.');
            await stage.until('done');
          },
          replies: [{ calls: [look('call_1')] }, { text: 'Fine.' }],
          send: asking,
        },
        'go-v1',
      );
      expect(requests).toHaveLength(2);
      expect(await engines()).toEqual([
        ['go', 'interrupted'],
        ['ts', 'done'],
      ]);
      const [{ messages: rows }] = stored as [{ messages: { plugin?: any; role: string }[] }];
      expect(rows.find(({ role }) => role === 'tool')!.plugin.intervention.status).toBe('aborted');
    });
  });

  describe('that are at work', () => {
    /** What the worker wrote after the conversation was taken from it. */
    const settle = async () => {
      const before = [await rowsOf(db), await operationsOf(db), await metadata()];
      await new Promise((resolve) => setTimeout(resolve, 3000));
      expect([await rowsOf(db), await operationsOf(db), await metadata()]).toEqual(before);
    };

    for (const act of ['stop', 'send'] as const)
      it(`${act} while a model answers`, async () => {
        const { promise, resolve } = Promise.withResolvers<void>();
        await players.play(
          {
            act: async (stage) => {
              await stage.vendorAsked(1);
              await new Promise((done) => setTimeout(done, 1000));
              loseGo(stage);
              if (act === 'stop')
                await stage.service.interruptTask({ operationId: stage.operationId, topicId });
              else await say(stage, 'And now?');
              await stage.until(act === 'stop' ? 'interrupted' : 'done');
              await new Promise((done) => setTimeout(done, 500));
              resolve();
              await settle();
            },
            end: act === 'stop' ? 'interrupted' : 'done',
            replies: [{ hold: promise, text: 'I can write.' }, { text: 'Nothing.' }],
          },
          'go-v1',
        );
        expect(await engines()).toEqual([
          ['go', 'interrupted'],
          ...(act === 'stop' ? [] : [['ts', 'done']]),
        ]);
        expect((await metadata()).runningOperation).toBeFalsy();
      });

    for (const act of ['stop', 'send'] as const)
      it(`${act} while a tool works`, async () => {
        const { promise, resolve } = Promise.withResolvers<void>();
        const begun = Promise.withResolvers<void>();
        atWork.current = async () => {
          begun.resolve();
          await promise;
        };
        const { requests } = await players.play(
          {
            act: async (stage) => {
              await begun.promise;
              loseGo(stage);
              if (act === 'stop')
                await stage.service.interruptTask({ operationId: stage.operationId, topicId });
              else await say(stage, 'And now?');
              await stage.until(act === 'stop' ? 'interrupted' : 'done');
              await new Promise((done) => setTimeout(done, 500));
              resolve();
              await settle();
            },
            end: act === 'stop' ? 'interrupted' : 'done',
            replies: [{ calls: [look('call_1')] }, { text: 'Nothing.' }, { text: 'Too late.' }],
          },
          'go-v1',
        );
        // The worker does not ask the model again.
        expect(requests).toHaveLength(act === 'stop' ? 1 : 2);
        expect((await engines())[0]).toEqual(['go', 'interrupted']);
      });

    it('take the user back after the client forgot the turn', async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      await players.play(
        {
          act: async (stage) => {
            await stage.vendorAsked(1);
            loseGo(stage);
            const { runningOperation: _gone, ...rest } = await metadata();
            await db.update(topics).set({ metadata: rest }).where(eq(topics.id, topicId));
            await say(stage, 'And now?');
            await stage.until('done');
            resolve();
          },
          replies: [{ hold: promise, text: 'I can write.' }, { text: 'Nothing.' }],
        },
        'go-v1',
      );
      expect((await engines())[0]).toEqual(['go', 'interrupted']);
    });

    it('do not take messages any more', async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      await players.play(
        {
          act: async (stage) => {
            const { operationId, service, vendorAsked } = stage;
            await vendorAsked(1);
            loseGo(stage);
            const request = { agentId, appContext: { topicId }, prompt: 'More' } as never;
            expect(
              await queueFollowUp(
                { db, userId },
                { followUpMode: 'steer', id: 'follow_1', request, scope },
              ),
            ).toEqual({ queued: false, reason: 'idle' });
            const entry = { createdAt: 1, id: 'job_1', joinOnly: true, request, userId } as never;
            expect(await appendBoundFollowUp({ db, userId }, operationId, { entry, scope })).toBe(
              'ended',
            );
            await service.interruptTask({ operationId, topicId });
            resolve();
          },
          end: 'interrupted',
          replies: [{ hold: promise, text: 'I can write.' }],
        },
        'go-v1',
      );
    });

    it('end with the sub-agents they started', async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      const flow = await players.play(
        {
          act: async (stage) => {
            const { operationId, service, vendorAsked } = stage;
            await vendorAsked(3);
            await new Promise((done) => setTimeout(done, 500));
            loseGo(stage);
            await service.interruptTask({ operationId, topicId });
            resolve();
            await settle();
          },
          end: 'interrupted',
          replies: [
            {
              calls: [
                {
                  args: { identifiers: ['lobe-agent'] },
                  id: 'call_0',
                  name: 'lobe-activator____activateTools',
                },
              ],
            },
            {
              calls: [
                {
                  args: { description: 'Look', instruction: 'Look it up.' },
                  id: 'call_1',
                  name: 'lobe-agent____callSubAgent',
                },
              ],
            },
            { hold: promise, text: 'It says' },
          ],
        },
        'go-v1',
      );
      expect(await engines()).toEqual([
        ['go', 'interrupted'],
        ['go', 'interrupted'],
      ]);
      expect(flow.stored.at(-1)).toMatchObject({ threads: [{ status: 'cancel' }] });
      const left = await db
        .select()
        .from(agentOperations)
        .where(and(eq(agentOperations.userId, userId), eq(agentOperations.status, 'running')));
      expect(left).toEqual([]);
    });
  });
});
