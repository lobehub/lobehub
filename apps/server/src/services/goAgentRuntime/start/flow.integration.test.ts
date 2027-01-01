// @vitest-environment node
/**
 * Plays the same conversations on the previous engine and on the Go engine, with
 * what a user does in the middle, and compares what the model vendor receives
 * and what the database holds in the end.
 *
 * Runs like parity.integration.test.ts.
 */
import { eq } from 'drizzle-orm';
import Redis from 'ioredis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { agents, agentSkills, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { aiAgentRouter } from '@/server/routers/lambda/aiAgent';
import { listFollowUps } from '@/server/services/aiAgent/steerQueue/followUps';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import { MessageService } from '@/server/services/message';
import type * as SkillAuthoring from '@/server/services/skillRegistry/skillAuthoring';
import { TrashService } from '@/server/services/trash';

import {
  agentId,
  type Engine,
  leadGroup,
  now,
  operationsOf,
  rowsOf,
  type Scenario,
  type Stage,
  topicId,
  userId,
} from './flow.testHelper';
import { openPlayers, type Players, scope } from './players.testHelper';
import { runShare } from './share.testHelper';

const { atWork, database } = vi.hoisted(() => {
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  // The stand-in for the vendors listens on this machine.
  process.env.SSRF_ALLOW_PRIVATE_IP_ADDRESS = '1';
  // The queue of messages for a run at work is kept there.
  process.env.REDIS_URL = process.env.AGENT_RUNTIME_INTEROP_REDIS_URL;
  process.env.REDIS_PREFIX = `flow-${process.pid}`;
  for (const name of ['ACCESS_KEY_ID', 'SECRET_ACCESS_KEY', 'BUCKET'])
    process.env[`S3_${name}`] = 'parity';
  process.env.S3_ENDPOINT = 'http://127.0.0.1:9';
  return {
    /** Waits in the middle of the tools that read the skills. */
    atWork: { current: undefined as ((api: string) => Promise<void>) | undefined },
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
        getSkill: async (params: Parameters<typeof service.getSkill>[0]) => {
          await atWork.current?.('getSkill');
          return service.getSkill(params);
        },
        listSkills: async (params: Parameters<typeof service.listSkills>[0]) => {
          await atWork.current?.('listSkills');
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

describe.skipIf(!redisUrl)('whole runs of both engines', () => {
  runShare();
  let db: LobeChatDatabase;
  let players: Players;

  beforeAll(async () => {
    players = await openPlayers(database, redisUrl!, new Redis(redisUrl!));
    db = players.db;
  }, 300_000);

  afterAll(() => players?.close());

  const operations = () => operationsOf(db);
  const compare = (scenario: () => Scenario) => players.compare(scenario);
  const play = (scenario: Scenario, engine: Engine) => players.play(scenario, engine);
  const queue: Players['queue'] = (...args) => players.queue(...args);

  const look = (id: string) => ({ args: {}, id, name: 'builtin-skills____listSkills' });
  const asking = {
    userInterventionConfig: { allowList: [], approvalMode: 'allow-list' as const },
  };
  type Caller = ReturnType<typeof aiAgentRouter.createCaller>;
  type Config = InternalExecAgentParams['userInterventionConfig'];
  const waiting = ['waiting_for_human'];
  const ask = (id: string) => ({
    args: {
      questions: [
        {
          header: 'Color',
          multiSelect: false,
          options: ['red', 'blue'].map((label) => ({ description: label, label })),
          question: 'Which color?',
        },
      ],
    },
    id,
    name: 'lobe-agent____askUserQuestion',
  });

  describe('decisions', { timeout: 180_000 }, () => {
    for (const decision of ['approved', 'rejected_continue', 'rejected'] as const)
      it(decision, async () => {
        await compare(() => ({
          act: async ({ note, send, until, waitingCalls }) => {
            await until(...waiting);
            await note();
            const [{ messageId, toolCallId }] = await waitingCalls();
            await send({
              parentMessageId: messageId,
              resumeApproval: {
                decision,
                parentMessageId: messageId,
                rejectionReason: decision === 'approved' ? undefined : 'Not this one',
                toolCallId,
              },
              ...asking,
            });
          },
          replies: [{ calls: [look('call_1')], text: 'Let me look.' }, { text: 'I can write.' }],
          send: asking,
        }));
      });

    it('answers a batch at once', async () => {
      await compare(() => ({
        act: async ({ note, send, until, waitingCalls }) => {
          await until(...waiting);
          await note();
          const calls = await waitingCalls();
          expect(calls).toHaveLength(2);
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

    type Change = Partial<typeof agents.$inferInsert>;
    /** Approves the only call there is, after the agent changed. */
    const approve = async (
      { db, send, until, waitingCalls }: Stage,
      change?: Change,
      params: Partial<InternalExecAgentParams> = asking,
    ) => {
      await until(...waiting);
      if (change) await db.update(agents).set(change).where(eq(agents.id, agentId));
      const [{ messageId, toolCallId }] = await waitingCalls();
      await send({
        parentMessageId: messageId,
        resumeApproval: { decision: 'approved', parentMessageId: messageId, toolCallId },
        ...params,
      });
    };
    const meanwhile: Record<string, Change> = {
      'got another model': { model: 'gpt-4.1-mini' },
      'was renamed and got another tool': { plugins: ['builtin-calculator'], title: 'Renamed' },
      'was told something else': { systemRole: 'You answer in two sentences.' },
    };
    for (const [what, change] of Object.entries(meanwhile))
      it(`approves after the agent ${what}`, async () => {
        await compare(() => ({
          act: (stage) => approve(stage, change),
          replies: [{ calls: [look('call_1')] }, { text: 'I can write.' }],
          send: asking,
        }));
      });

    // The previous engine started a run that knew nothing of these.
    const chosen: Record<string, Partial<InternalExecAgentParams>> = {
      'a model': { model: 'gpt-4.1-mini', provider: 'openai' },
      'instructions': { instructions: 'Mention the weather.' },
      'tools': { additionalPluginIds: ['builtin-calculator'], selectedToolIds: ['lobe-creds'] },
    };
    for (const [what, first] of Object.entries(chosen))
      it(`forgets ${what} the first message chose`, async () => {
        await compare(() => ({
          act: (stage) => approve(stage),
          replies: [{ calls: [look('call_1')] }, { text: 'I can write.' }],
          send: { ...asking, ...first },
        }));
      });

    it('approves twice, and the agent changes each time', async () => {
      await compare(() => ({
        act: async (stage) => {
          await approve(stage, { systemRole: 'You answer in two sentences.' });
          await stage.vendorAsked(2);
          await approve(stage, { model: 'gpt-4.1-mini', plugins: ['builtin-calculator'] });
        },
        replies: [
          {
            calls: [
              {
                args: { identifiers: ['lobe-creds'] },
                id: 'call_1',
                name: 'lobe-activator____activateTools',
              },
            ],
          },
          { calls: [look('call_2')] },
          { text: 'I can write.' },
        ],
        send: asking,
      }));
    });

    it('approves after a tool that was activated is turned off', async () => {
      await compare(() => ({
        act: async (stage) => {
          await approve(stage);
          await stage.vendorAsked(2);
          await approve(stage, {
            plugins: [{ identifier: 'lobe-creds', mode: 'disabled' }] as never,
          });
        },
        replies: [
          {
            calls: [
              {
                args: { identifiers: ['lobe-creds'] },
                id: 'call_1',
                name: 'lobe-activator____activateTools',
              },
            ],
          },
          { calls: [look('call_2')] },
          { text: 'I can write.' },
        ],
        send: asking,
      }));
    });
  });

  describe('questions', { timeout: 180_000 }, () => {
    for (const outcome of ['submitted', 'skipped'] as const)
      it(outcome, async () => {
        await compare(() => ({
          act: async ({ db, note, send, until, waitingCalls }) => {
            await until(...waiting);
            await note();
            await db
              .update(agents)
              .set({ plugins: ['builtin-calculator'], title: 'Renamed' })
              .where(eq(agents.id, agentId));
            const [{ messageId, toolCallId }] = await waitingCalls();
            await send({
              parentMessageId: messageId,
              resumeToolResult: {
                content: outcome === 'submitted' ? 'User submitted: blue' : 'User skipped.',
                outcome,
                parentMessageId: messageId,
                pluginState: outcome === 'submitted' ? { askUserAnswers: { color: 'blue' } } : {},
                rejectionReason: outcome === 'skipped' ? 'no idea' : undefined,
                toolCallId,
              },
            });
          },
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
            { calls: [ask('call_1')] },
            { text: 'I can write.' },
          ],
          // Nothing but this tool asks in this mode.
          send: { userInterventionConfig: { approvalMode: 'auto-run' } },
        }));
      });
  });

  describe('answers', { timeout: 180_000 }, () => {
    it('asks again after the vendor failed', async () => {
      await compare(() => ({
        replies: [{ status: 503, text: 'Overloaded' }, { text: 'I can write.' }],
      }));
    });

    it('asks again after an answer broke off', async () => {
      await compare(() => ({
        replies: [{ cut: 1, text: 'I can' }, { text: 'I can write.' }],
      }));
    });

    it('ends with the error of a vendor that refuses', async () => {
      await compare(() => ({
        end: 'error',
        replies: Array.from({ length: 12 }, () => ({ status: 400, text: 'Bad request' })),
      }));
    });

    it('ends when the vendor keeps failing', async () => {
      await compare(() => ({
        end: 'error',
        replies: Array.from({ length: 60 }, () => ({ status: 503, text: 'Overloaded' })),
      }));
    });

    it('goes on in the next turn', async () => {
      await compare(() => ({
        act: async ({ send, until }) => {
          await until('done');
          await send({
            clientIds: players.newIds(),
            prompt: 'And now?',
            userInterventionConfig: { approvalMode: 'headless' },
          });
        },
        replies: [{ calls: [look('call_1')] }, { text: 'I can write.' }, { text: 'Nothing.' }],
      }));
    });

    const todos = (id: string, name: string, args: unknown) => ({
      calls: [{ args, id, name: `lobe-agent____${name}` }],
    });
    /** Three turns, between which the skills and the todos change. */
    const later = (between: (stage: Stage) => Promise<void>): Scenario => ({
      act: async (stage) => {
        for (const prompt of ['And now?', 'And then?']) {
          await stage.until('done');
          await stage.db.insert(agentSkills).values({
            content: 'Slowly.',
            description: `How to answer ${prompt}`,
            identifier: `skill-${prompt.length}`,
            manifest: { description: `How to answer ${prompt}`, name: prompt } as never,
            name: `skill-${prompt.length}`,
            source: 'user',
            userId,
          });
          await between(stage);
          await stage.send({
            clientIds: players.newIds(),
            prompt,
            userInterventionConfig: { approvalMode: 'headless' },
          });
        }
      },
      replies: [
        todos('call_1', 'createTodos', { adds: ['Read', 'Write'] }),
        { calls: [look('call_2')] },
        { text: 'I can write.' },
        todos('call_3', 'updateTodos', { operations: [{ index: 0, type: 'complete' }] }),
        { text: 'One is done.' },
        { text: 'Nothing.' },
      ],
    });

    it('goes on with other skills and todos', async () => {
      await compare(() => later(async () => {}));
    });

    it('goes on an hour later', async () => {
      await compare(() => later(({ hourLater }) => hourLater()));
    });

    it('goes on after a turn of the previous engine', async () => {
      await compare(() => ({ ...later(({ moveTopic }) => moveTopic()), before: true }));
    });

    it('goes on an hour after a turn of the previous engine', async () => {
      await compare(() => ({
        ...later(async ({ hourLater, moveTopic }) => {
          await hourLater();
          await moveTopic();
        }),
        before: true,
      }));
    });

    it('runs several tools, some of which nobody knows', async () => {
      await compare(() => ({
        replies: [
          {
            calls: [
              look('call_1'),
              { args: {}, id: 'call_2', name: 'nothing____here' },
              { args: { name: 'x' }, id: 'call_3', name: 'builtin-skills____getSkill' },
            ],
          },
          { calls: [look('call_4')], text: 'Once more.' },
          { text: 'I can write.' },
        ],
      }));
    });

    it('goes on after the user compacted the conversation', async () => {
      await compare(() => ({
        act: async ({ db, engine, send, until }) => {
          await until('done');
          const rows = await db.select().from(messages).where(eq(messages.topicId, topicId));
          const service = new MessageService(db, userId);
          const { messageGroupId } = await service.createCompressionGroup(
            topicId,
            rows.map(({ id }) => id),
            { agentId, requireIdleBranch: engine === 'go-v1', topicId },
          );
          await service.finalizeCompression(messageGroupId, 'They talked about skills.', {
            agentId,
            topicId,
          });
          await send({
            clientIds: players.newIds(),
            prompt: 'And now?',
            userInterventionConfig: { approvalMode: 'headless' },
          });
        },
        replies: [{ calls: [look('call_1')] }, { text: 'I can write.' }, { text: 'Nothing.' }],
      }));
    });

    it('summarizes a long conversation', async () => {
      await compare(() => ({
        prepare: async (db) => {
          const at = (seconds: number) => ({
            agentId,
            createdAt: new Date(now.getTime() - 600_000 + seconds * 1000),
            topicId,
            updatedAt: new Date(now.getTime() - 600_000 + seconds * 1000),
            userId,
          });
          for (let index = 0; index < 12; index++)
            await db.insert(messages).values({
              ...at(index),
              content: `Part ${index}. ${'Some words that fill the window. '.repeat(1500)}`,
              id: `msg_old_${index}`,
              parentId: index ? `msg_old_${index - 1}` : null,
              role: index % 2 ? 'assistant' : 'user',
            });
        },
        replies: [{ text: 'They talked about words.' }, { text: 'I can write.' }],
      }));
    });
  });

  describe('messages for a run at work', { timeout: 180_000 }, () => {
    for (const mode of ['steer', 'queue'] as const)
      for (const moment of ['before a tool', 'during the last answer'] as const)
        it(`${mode} ${moment}`, async () => {
          await compare(() => {
            const { promise, resolve } = Promise.withResolvers<void>();
            const first = moment === 'before a tool' ? { calls: [look('call_1')] } : {};
            return {
              act: async ({ vendorAsked }) => {
                await vendorAsked(1);
                await queue('Be brief.', mode);
                resolve();
                await vendorAsked(moment === 'before a tool' && mode === 'queue' ? 3 : 2);
              },
              replies: [
                { hold: promise, text: 'Let me see.', ...first },
                { text: 'I can write.' },
                { text: 'Words.' },
              ],
            };
          });
        });
  });

  describe('messages for a run that waits', { timeout: 270_000 }, () => {
    const approvalMode = 'allow-list' as const;
    const some: Config = { allowList: ['builtin-skills/getSkill'], approvalMode };
    const always: Config = {
      ...some,
      allowList: [...some.allowList!, 'builtin-skills/listSkills'],
    };
    const read = (id: string) => ({
      args: { name: 'x' },
      id,
      name: 'builtin-skills____getSkill',
    });
    const headless: Config = { approvalMode: 'headless' };
    const autoRun: Config = { approvalMode: 'auto-run' };
    type Message = [prompt: string, mode?: 'queue' | 'steer', config?: Config];
    type Decide = (stage: Stage) => Promise<unknown>;
    const decide =
      (decision: 'approved' | 'rejected' | 'rejected_continue', config = some): Decide =>
      async ({ send, waitingCalls }) => {
        const [{ messageId: parentMessageId, toolCallId }] = await waitingCalls();
        await send({
          parentMessageId,
          resumeApproval: { decision, parentMessageId, toolCallId },
          userInterventionConfig: config,
        });
      };
    const answer: Decide = async ({ send, waitingCalls }) => {
      const [{ messageId: parentMessageId, toolCallId }] = await waitingCalls();
      await send({
        parentMessageId,
        resumeToolResult: {
          content: 'User submitted: blue',
          outcome: 'submitted',
          parentMessageId,
          pluginState: { askUserAnswers: { color: 'blue' } },
          toolCallId,
        },
        userInterventionConfig: autoRun,
      });
    };
    const stop: Decide = async ({ operationId, service, waitingCalls }) => {
      const calls = await waitingCalls();
      await service.stopPendingApproval({
        batchId: calls[0].batchId,
        operationId,
        toolMessageIds: calls.map(({ messageId }) => messageId),
        topicId,
      });
    };
    const left = async () => (await listFollowUps({ db }, scope)).map(({ prompt }) => prompt);
    /** Every message was answered. */
    const answered = (sent: Message[]) =>
      vi.waitFor(
        async () => {
          const rows = await rowsOf(db);
          const said = rows.filter(({ role }) => role === 'user').map(({ content }) => content);
          for (const [prompt] of sent) expect(said.join()).toContain(prompt);
          const { content, role } = rows.at(-1)!;
          expect(role === 'assistant' && content !== '...').toBe(true);
          for (const { status } of await operations()) expect(status).toBe('done');
        },
        { interval: 200, timeout: 60_000 },
      );
    const pause = () => new Promise((resolve) => setTimeout(resolve, 1000));
    /** Holds the next tool that needs no approval until it is let go. */
    const holdTool = () => {
      const begun = Promise.withResolvers<void>();
      const { promise, resolve } = Promise.withResolvers<void>();
      atWork.current = async (api) => {
        if (api !== 'getSkill') return;
        atWork.current = undefined;
        begun.resolve();
        await promise;
      };
      return { begun: begun.promise, letGo: resolve };
    };

    interface Case {
      /** Sent while the next tool after the decision runs. */
      after?: Message;
      before: Message[];
      /** An approval, if nothing is said. */
      decide?: Decide;
      /** The messages come while a tool still runs, before the run waits. */
      early?: true;
      end?: 'interrupted';
      question?: true;
      /** The messages stay in the queue. */
      stays?: true;
    }
    const brief: Message = ['Be brief.', 'steer', some];
    const kind: Message = ['And kind.', 'steer', some];
    const cli: Message = ['Be brief.', 'steer', headless];
    const question = { decide: answer, question: true } as const;
    const stopped: Case = { before: [brief], decide: stop, end: 'interrupted', stays: true };
    const cases: Record<string, Case> = {
      'approve': { before: [brief, kind] },
      'approve, sent early': { before: [brief], early: true },
      'approve, for the queue': {
        before: [['Be brief.', 'queue', some]],
      },
      'approve, with other settings': { before: [cli] },
      'reject, sent early': { before: [brief], decide: decide('rejected'), early: true },
      'reject and go on': { before: [brief], decide: decide('rejected_continue') },
      'answer': { before: [['Be brief.', 'steer', autoRun]], ...question },
      'answer, sent early': { before: [['Be brief.', 'steer', autoRun]], ...question, early: true },
      'stop': stopped,
      'stop, sent early': { ...stopped, early: true },
      'another one later': { after: kind, before: [brief] },
      'one with other settings later': {
        after: ['And kind.', 'steer', headless],
        before: [brief],
      },
      'one later behind one with other settings': {
        after: kind,
        before: [cli],
      },
      'one for the queue later': {
        after: ['And kind.', 'queue', some],
        before: [brief],
      },
      'one with the settings of the decision': {
        after: ['And kind.', 'steer', always],
        before: [],
        decide: decide('approved', always),
      },
      'one with the settings from before the decision': {
        after: kind,
        before: [],
        decide: decide('approved', always),
      },
    };
    for (const [name, one] of Object.entries(cases))
      it(name, async () => {
        await compare(() => {
          const first = holdTool();
          return {
            act: async (stage) => {
              const sendAll = async () => {
                for (const message of one.before) await queue(...message);
              };
              await first.begun;
              if (one.early) await sendAll();
              first.letGo();
              await stage.until(...waiting);
              if (!one.early) await sendAll();
              await pause();
              expect(await left()).toEqual(one.before.map(([prompt]) => prompt));
              await stage.note();
              const second = one.after && holdTool();
              await (one.decide ?? decide('approved'))(stage);
              if (second) {
                await second.begun;
                await queue(...one.after!);
                second.letGo();
              }
              if (!one.stays) return answered([...one.before, ...(one.after ? [one.after] : [])]);
              // The user sees them all the time, also while the run ends.
              for (const end = Date.now() + 1000; Date.now() < end;)
                expect(await left()).toEqual(one.before.map(([prompt]) => prompt));
            },
            end: one.end,
            replies: [
              ...(one.question
                ? [
                    {
                      calls: [
                        {
                          args: { identifiers: ['lobe-agent'] },
                          id: 'call_0',
                          name: 'lobe-activator____activateTools',
                        },
                      ],
                    },
                  ]
                : []),
              {
                calls: [read('call_1'), one.question ? ask('call_2') : look('call_2')],
              },
              { calls: [read('call_3')], text: 'First.' },
              { text: 'Second.' },
              { text: 'Third.' },
              { text: 'Fourth.' },
            ],
            send: { userInterventionConfig: one.question ? autoRun : some },
          };
        });
      });
  });

  describe('messages a stopped run left', { timeout: 180_000 }, () => {
    for (const [name, more] of [
      ['follow the next answer', undefined],
      ['join with a new one', 'steer'],
      ['wait with a new one for the queue', 'queue'],
    ] as const)
      it(name, async () => {
        await compare(() => {
          const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
          return {
            act: async ({ note, operationId, send, service, until, vendorAsked }) => {
              await vendorAsked(1);
              await queue('Be brief.');
              await service.interruptTask({ operationId, topicId });
              await until('interrupted');
              first.resolve();
              await new Promise((resolve) => setTimeout(resolve, 1000));
              const left = async () =>
                (await listFollowUps({ db }, scope)).map(({ prompt }) => prompt);
              expect(await left()).toEqual(['Be brief.']);
              await note();
              await send({
                clientIds: players.newIds(),
                prompt: 'Are you there?',
                userInterventionConfig: { approvalMode: 'headless' },
              });
              await vendorAsked(2);
              expect(await left()).toEqual(['Be brief.']);
              if (more) await queue('And kind.', more);
              second.resolve();
              await vi.waitFor(
                async () => {
                  expect(await left()).toEqual([]);
                  const rows = await rowsOf(db);
                  const said = rows.map(({ content }) => content).join();
                  expect(said).toContain('Be brief.');
                  if (more) expect(said).toContain('And kind.');
                  expect(rows.at(-1)).toMatchObject({ role: 'assistant' });
                  expect(rows.at(-1)!.content).not.toBe('...');
                  expect((await operations()).at(-1)!.status).toBe('done');
                },
                { interval: 200, timeout: 60_000 },
              );
            },
            replies: [
              { hold: first.promise, text: 'I can write.' },
              { calls: [look('call_1')], hold: second.promise, text: 'Yes.' },
              { text: 'Second.' },
              { text: 'Third.' },
              { text: 'Fourth.' },
            ],
          };
        });
      });
  });

  describe('limits', { timeout: 180_000 }, () => {
    it('ends at the most steps', async () => {
      await compare(() => ({
        replies: Array.from({ length: 6 }, (_, index) => ({
          calls: [look(`call_${index}`)],
          text: `Step ${index}`,
        })),
        send: { maxSteps: 3 },
      }));
    });

    it.each([
      // An answer and the tools it calls are a step each.
      { answers: 2, maxSteps: 3 },
      { answers: 2, maxSteps: 4 },
      { answers: 5 },
      // The closing answer is one of the calls.
      { answers: 0, maxLlmCalls: 1 },
      { answers: 2, maxLlmCalls: 3 },
      { answers: 5, maxLlmCalls: 60 },
      { answers: 1, maxLlmCalls: 2, maxSteps: 60 },
    ])('ends at the limits a client asks for: %o', async ({ answers, maxLlmCalls, maxSteps }) => {
      const calling = Array.from({ length: 5 }, (_, index) => ({
        calls: [{ ...look(`call_${index}`), args: { page: index } }],
        text: `Step ${index}`,
      }));
      const { requests } = await compare(() => ({
        replies: [...calling.slice(0, answers), { text: 'That is all.' }],
        send: { clientIds: undefined, maxLlmCalls, maxSteps },
        start: (params) =>
          aiAgentRouter
            .createCaller({ jwtPayload: { userId }, userId })
            .execAgent(params as Parameters<Caller['execAgent']>[0]),
      }));
      const offersTools = requests.map(({ body }) => !!JSON.parse(body).tools?.length);
      // Only the last request of a run that used up its limit has no tools.
      expect(offersTools).toEqual([...Array.from({ length: answers }, () => true), answers === 5]);
      const [run] = await operations();
      expect(run).toMatchObject({
        llmCalls: answers + 1,
        maxSteps: maxSteps ?? null,
        status: 'done',
      });
    });

    it('counts the calls of a run anew after an approval', async () => {
      const { requests } = await compare(() => ({
        act: async ({ send, until, waitingCalls }) => {
          await until(...waiting);
          const [{ messageId, toolCallId }] = await waitingCalls();
          await send({
            maxLlmCalls: 2,
            parentMessageId: messageId,
            resumeApproval: { decision: 'approved', parentMessageId: messageId, toolCallId },
            userInterventionConfig: { approvalMode: 'headless' },
          });
        },
        replies: [
          { calls: [look('call_1')] },
          { calls: [{ ...look('call_2'), args: { page: 2 } }] },
          { text: 'That is all.' },
        ],
        send: asking,
      }));
      expect(requests.map(({ body }) => !!JSON.parse(body).tools?.length)).toEqual([
        true,
        true,
        false,
      ]);
    });

    it('stops a model that repeats itself', async () => {
      await compare(() => ({
        replies: Array.from({ length: 14 }, (_, index) => ({ calls: [look(`call_${index}`)] })),
      }));
    });

    it('stops a model that only calls what nobody knows', async () => {
      await compare(() => ({
        replies: Array.from({ length: 6 }, (_, index) => ({
          calls: [{ args: {}, id: `call_${index}`, name: 'nothing____here' }],
        })),
      }));
    });
  });

  describe('sub-agents', { timeout: 180_000 }, () => {
    const activate = {
      calls: [
        {
          args: { identifiers: ['lobe-agent'] },
          id: 'call_0',
          name: 'lobe-activator____activateTools',
        },
      ],
    };
    const dispatch = (args = {}) => ({
      calls: [
        {
          args: { description: 'Look', instruction: 'Look it up.', ...args },
          id: 'call_1',
          name: 'lobe-agent____callSubAgent',
        },
      ],
    });
    it('waits for one', async () => {
      await compare(() => ({
        replies: [
          activate,
          dispatch(),
          { calls: [look('call_2')] },
          { text: 'It says words.' },
          { text: 'I can write.' },
        ],
      }));
    });

    // The previous engine left the row waiting and the sub-agent at work.
    it('stops with one at work', async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      const flow = await play(
        {
          act: async ({ operationId, service, until, vendorAsked }) => {
            await vendorAsked(3);
            await new Promise((done) => setTimeout(done, 1000));
            await service.interruptTask({ operationId, topicId });
            await until('interrupted');
            await vi.waitFor(
              async () =>
                expect((await operations()).map(({ status }) => status)).toEqual([
                  'interrupted',
                  'interrupted',
                ]),
              { interval: 100, timeout: 30_000 },
            );
            resolve();
          },
          end: 'interrupted',
          replies: [activate, dispatch(), { hold: promise, text: 'It says' }],
        },
        'go-v1',
      );
      expect(flow.requests).toHaveLength(3);
      expect(flow.stored.at(-1)).toMatchObject({ threads: [{ status: 'cancel' }] });
    });
  });

  // A task reports to the agent that created it, in the conversation it was created in.
  it('wakes an agent in the conversation of another', { timeout: 180_000 }, async () => {
    const guest = 'agt_flow_guest';
    const callback = 'task-cb-flow';
    const { stored } = await compare(() => ({
      prepare: async (db) => {
        await db.insert(agents).values({
          chatConfig: { enableAgentMode: true },
          id: guest,
          model: 'gpt-4o',
          plugins: [],
          provider: 'openai',
          systemRole: 'You look after tasks.',
          title: 'Guest',
          userId,
        });
        await db.insert(messages).values({
          agentId: guest,
          content: 'The task is done.',
          createdAt: now,
          id: callback,
          role: 'taskCallback',
          topicId,
          userId,
        });
      },
      replies: [{ calls: [look('call_1')] }, { text: 'It is done.' }],
      send: {
        agentId: guest,
        clientIds: undefined,
        parentMessageId: callback,
        prompt: 'Process 1 completed task result',
        suppressUserMessage: true,
        trigger: 'task_callback',
        turnSource: { kind: 'callback', sourceId: callback },
      },
    }));
    expect(stored.at(-1)).toMatchObject({ runs: [{ status: 'done', toolCalls: 1 }] });
    expect((await rowsOf(db)).at(-1)).toMatchObject({ agentId: guest, content: 'It is done.' });
  });

  it('asks two members of a group at once', { timeout: 180_000 }, async () => {
    const members = ['agt_flow_one', 'agt_flow_two'];
    const groupId = 'cg_flow';
    const broadcast = { agentIds: members, instruction: 'Compute it.' };
    // The two answer in any order, so only the rows of the call are compared.
    const callRows = async (engine: Engine) => {
      const { stored } = await play(
        {
          act: () =>
            vi.waitFor(
              async () =>
                expect((await operations()).map(({ status }) => status)).toEqual([
                  'done',
                  'done',
                  'done',
                ]),
              { interval: 100, timeout: 45_000 },
            ),
          prepare: (db) => leadGroup(db, groupId, members),
          replies: [
            {
              calls: [
                { args: broadcast, id: 'call_1', name: 'builtin-group-management____broadcast' },
              ],
            },
            { text: 'I say 42.' },
            { text: 'I say 42.' },
            { text: 'They agree.' },
          ],
          send: { appContext: { groupId, topicId } },
        },
        engine,
      );
      const { messages } = stored.at(-1) as { messages: { parentId: string; role: string }[] };
      return messages.filter(({ role }) => role === 'tool');
    };
    const expected = await callRows('legacy');
    expect(expected.map(({ parentId }) => parentId)).toEqual(['assistant#0', 'tool#0', 'tool#0']);
    expect(await callRows('go-v1')).toEqual(expected);
  });

  describe('control', { timeout: 180_000 }, () => {
    it('stops an answer that is being written', async () => {
      await compare(() => {
        const { promise, resolve } = Promise.withResolvers<void>();
        return {
          act: async ({ operationId, service, until, vendorAsked }) => {
            await vendorAsked(1);
            await new Promise((done) => setTimeout(done, 1000));
            await service.interruptTask({ operationId, topicId });
            await until('interrupted');
            resolve();
          },
          end: 'interrupted',
          replies: [{ hold: promise, text: 'I can write.' }],
        };
      });
    });

    it('stops a tool at work', async () => {
      await compare(() => {
        const { promise, resolve } = Promise.withResolvers<void>();
        const begun = Promise.withResolvers<void>();
        atWork.current = async () => {
          begun.resolve();
          await promise;
        };
        return {
          act: async ({ operationId, service, until }) => {
            await begun.promise;
            await service.interruptTask({ operationId, topicId });
            await until('interrupted');
            resolve();
            atWork.current = undefined;
          },
          end: 'interrupted',
          replies: [{ calls: [look('call_1')], text: 'Let me look.' }],
        };
      });
    });

    it('stops a run that waits for a decision', async () => {
      await compare(() => ({
        act: async ({ note, operationId, service, until, waitingCalls }) => {
          await until(...waiting);
          await note();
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

    // What the user removes goes to the trash, with the conversations of an agent.
    const removals: Record<string, () => Promise<unknown>> = {
      'the agent': () => new TrashService(db, userId).trashAgent(agentId),
      'the conversation': () => new TrashService(db, userId).trashTopics([topicId]),
    };
    for (const [what, remove] of Object.entries(removals))
      it(`ends once ${what} was deleted while a tool ran`, async () => {
        const { stored } = await compare(() => {
          const { promise, resolve } = Promise.withResolvers<void>();
          const begun = Promise.withResolvers<void>();
          atWork.current = async () => {
            atWork.current = undefined;
            begun.resolve();
            await promise;
          };
          return {
            act: async () => {
              await begun.promise;
              await remove();
              resolve();
            },
            end: 'error',
            // Only Go also keeps the error with the answer, which nobody sees any more.
            read: async () => {
              const [{ completionReason, error, llmCalls }] = await operations();
              const { message, type } = error as { message: string; type: string };
              return {
                completionReason,
                llmCalls,
                // The one names the tool message, the other the answer that called it.
                message: message.replace(/msg_\w+/, '<message>'),
                type,
              };
            },
            replies: [{ calls: [look('call_1')], text: 'Let me look.' }, { text: 'I can write.' }],
          };
        });
        expect(stored).toEqual([
          {
            completionReason: 'error',
            llmCalls: 1,
            message: expect.stringMatching(
              /^Conversation parent message <message> no longer exists/,
            ),
            type: 'ConversationParentMissing',
          },
        ]);
      });

    it('goes on after a worker was killed', async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      const flow = await play(
        {
          act: async ({ vendorAsked }) => {
            await vendorAsked(2);
            await players.worker.replaceEngine();
            await vendorAsked(3);
            resolve();
          },
          replies: [{ calls: [look('call_1')] }, { hold: promise }, { text: 'I can write.' }],
        },
        'go-v1',
      );
      expect(flow.requests).toHaveLength(3);
      expect(flow.requests[2]).toEqual(flow.requests[1]);
      const [{ messages: rows }] = flow.stored as {
        messages: { content: string; role: string }[];
      }[];
      expect(rows.map(({ content, role }) => [role, content])).toEqual([
        ['user', 'What can you do?'],
        ['assistant', ''],
        ['tool', expect.not.stringContaining('rejected')],
        ['assistant', 'I can write.'],
      ]);
    });
  });
});
