// @vitest-environment node
/**
 * What a user does to a turn, and reads of it, against the real Go engine.
 *
 * Runs like start/parity.integration.test.ts.
 */
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { Code, ConnectError } from '@connectrpc/connect';
import { buildLlmRelayChannelId, llmRelayChannelScope } from '@lobechat/agent-gateway-client';
import { isGoOperation } from '@lobechat/const/operationId';
import { countRequestPayloadTokens } from '@lobechat/context-engine';
import { getTestDatabaseUrl, getTestDB } from '@lobechat/database/test-utils';
import type { McpElicitationCall } from '@lobechat/mcp-elicitation/types';
import { and, asc, eq } from 'drizzle-orm';
import Redis from 'ioredis';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest';

import { TopicModel } from '@/database/models/topic';
import {
  agentOperations,
  agents,
  aiProviders,
  messagePlugins,
  messages,
  threads,
  topics,
  userInstalledPlugins,
  users,
} from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import { branchHead } from '@/database/utils/turnBranch';
import { registerTurnDeletion } from '@/database/utils/turnDeletion';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { aiAgentRouter } from '@/server/routers/lambda/aiAgent';
import { aiChatRouter } from '@/server/routers/lambda/aiChat';
import { mcpElicitationRouter } from '@/server/routers/lambda/mcpElicitation';
import { messageRouter } from '@/server/routers/lambda/message';
import { AiAgentService } from '@/server/services/aiAgent';
import {
  listFollowUps,
  queueFollowUp,
  withdrawFollowUp,
} from '@/server/services/aiAgent/steerQueue/followUps';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import { deviceGateway } from '@/server/services/deviceGateway';
import { HeterogeneousAgentService } from '@/server/services/heterogeneousAgent';
import * as deviceTunnel from '@/server/services/mcp/deviceTunnel';

import {
  createProducerElicitationHost,
  DeviceMcpRuntime,
  mcpInvocationFingerprint,
  McpInvocationRegistry,
  runProducedMcpCall,
} from '../../../../../../packages/device-mcp/src';
import { roundUnderWayMessage } from '../admissionError';
import type { HostOperation } from '../host/operation';
import { ToolHost } from '../host/toolHost';
import { openAsk } from '../start/ask';
import { acceptedTurn } from '../start/launch';
import { openVendor } from '../start/vendor.testHelper';
import { openWorker } from '../start/worker.testHelper';
import { contextSummary, previewContext } from './context';
import { drainDeleted, noteDeleted } from './deletion';
import { switchModel } from './model';
import { turnServices } from './services';
import { turnSnapshot } from './view';

const { database } = vi.hoisted(() => {
  const { privateKey } = process
    .getBuiltinModule('node:crypto')
    .generateKeyPairSync('rsa', { modulusLength: 2048 });
  // An external agent signs in with a token of its run.
  process.env.JWKS_KEY = JSON.stringify({
    keys: [{ ...privateKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'test' }],
  });
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  // The stand-in for the vendors listens on this machine.
  process.env.SSRF_ALLOW_PRIVATE_IP_ADDRESS = '1';
  process.env.REDIS_URL = process.env.AGENT_RUNTIME_INTEROP_REDIS_URL;
  process.env.REDIS_PREFIX = `turn-${process.pid}`;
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
const userId = 'user_turn_worker';
const agentId = 'agt_turn_worker';
const topicId = 'tpc_turn_worker';
const caller = { userId };
const model = { model: 'gpt-4o', provider: 'openai' };
const scope = { threadId: null, topicId, userId };
const wait = { interval: 50, timeout: 30_000 };
const listSkills = { args: {}, id: 'call_1', name: 'builtin-skills____listSkills' };

let db: LobeChatDatabase;
let vendor: Awaited<ReturnType<typeof openVendor>>;
let worker: Awaited<ReturnType<typeof openWorker>>;
let redis: Redis;

const services = () => turnServices(db, worker.deployment);
const ended = (turnId: string) =>
  vi.waitFor(async () => {
    const [{ status }] = await db
      .select({ status: agentOperations.status })
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    expect(status, worker.log.slice(-5).join('')).toBe('done');
  }, wait);
const asked = (times: number) =>
  vi.waitFor(() => expect(vendor.requests.length).toBeGreaterThanOrEqual(times), wait);
const body = (index: number) => JSON.parse(vendor.requests[index].body);
const send = async (prompt: string, params: Partial<InternalExecAgentParams> = {}) => {
  const { operationId } = await new AiAgentService(db, userId).execAgent({
    agentId,
    appContext: { topicId },
    clientCapabilities: ['go-v1'],
    interactiveStart: true,
    prompt,
    trigger: 'chat',
    userInterventionConfig: { approvalMode: 'headless' },
    ...params,
  });
  expect(operationId).toMatch(/^op_\d{13}_.+_go_[\da-f]{32}$/);
  return operationId;
};
const steer = (id: string, prompt: string) =>
  queueFollowUp(
    { db, userId },
    {
      followUpMode: 'steer',
      id,
      request: {
        agentId,
        appContext: { topicId },
        prompt,
        userInterventionConfig: { approvalMode: 'headless' },
      } as never,
      scope,
    },
  );
const rows = () =>
  db.select().from(messages).where(eq(messages.topicId, topicId)).orderBy(asc(messages.createdAt));
/** What Go still has of a turn. LobeHub Server marks for a while what it heard of one. */
const kept = (turnId: string) => redis.keys(`*{${turnId}}*`);

describe.skipIf(!redisUrl)('a turn of the real engine', { timeout: 120_000 }, () => {
  beforeAll(async () => {
    db = await getTestDB();
    database.current = db;
    redis = new Redis(redisUrl!);
    vendor = await openVendor();
    worker = await openWorker({
      databaseUrl: await getTestDatabaseUrl(),
      db,
      redisUrl: redisUrl!,
    });
  }, 300_000);

  afterAll(async () => {
    registerTurnDeletion();
    worker?.close();
    vendor?.close();
    await db?.delete(users).where(eq(users.id, userId));
    redis?.disconnect();
  });

  const setUp = async (engine: 'go-v1' | 'legacy' = 'go-v1') => {
    await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
    await db.delete(users).where(eq(users.id, userId));
    await db.insert(users).values({ id: userId });
    const vault = await KeyVaultsGateKeeper.initWithEnvKey();
    await db.insert(aiProviders).values({
      enabled: true,
      id: 'openai',
      keyVaults: await vault.encrypt(
        JSON.stringify({ apiKey: 'sk-test-turn', baseURL: `${vendor.url}/v1` }),
      ),
      settings: {},
      source: 'builtin',
      userId,
    });
    await db.insert(agents).values({
      ...model,
      chatConfig: { enableAgentMode: true },
      id: agentId,
      plugins: [],
      systemRole: 'You answer in one sentence.',
      title: 'Turn',
      userId,
    });
    await db.insert(topics).values({
      agentId,
      id: topicId,
      metadata: engine === 'go-v1' ? { harness: engine } : {},
      title: 'T',
      userId,
    });
  };
  beforeEach(() => setUp());

  it('is shown while it answers and after it ended', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    vendor.plan([{ hold: promise, text: 'I can write.' }]);
    const turnId = await send('What can you do?');
    await asked(1);

    const live = await vi.waitFor(async () => {
      const found = await turnSnapshot(services(), caller, turnId);
      expect(found.text).toBe('I can write.');
      return found;
    }, wait);
    expect(live).toMatchObject({ ...model, scope: 'owner', status: 'running', turnId });
    const answer = (await rows()).at(-1)!;
    expect(live.messageId).toBe(answer.id);

    resolve();
    await ended(turnId);
    expect(await turnSnapshot(services(), caller, turnId)).toMatchObject({
      messageId: answer.id,
      openCalls: [],
      status: 'done',
      text: 'I can write.',
    });
  });

  it('is measured as the request that is really sent', async () => {
    vendor.plan([{ calls: [listSkills], text: 'Let me see.' }, { text: 'I can write.' }]);
    const first = await send('What can you do?');
    await ended(first);

    const preview = await previewContext(services(), caller, { ...model, agentId, topicId });
    vendor.plan([{ text: 'A poem.' }]);
    const second = await send('Then write something.');
    await ended(second);

    const { messages: sent, tools } = body(0);
    expect(sent.at(-1)).toMatchObject({ role: 'user' });
    const typed = countRequestPayloadTokens({ messages: [sent.at(-1)] });
    const all = countRequestPayloadTokens({ messages: sent, tools });
    expect(preview.input).toBe(all.total - typed.total);
    expect(preview).toMatchObject({ ...model, compression: 'none', estimated: true });

    const summary = await contextSummary(services(), caller, second);
    expect(summary.last).toMatchObject({ estimated: false, input: 10 });
    expect(summary.llmCalls).toHaveLength(1);
  });

  const chosen = { commandId: 'switch-1', model: 'gpt-4.1-mini', provider: 'openai' };
  /** Chooses another model while the first answer is being written. */
  const switchDuringAnswer = async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    vendor.plan([{ calls: [listSkills], hold: promise }, { text: 'I can write.' }]);
    const turnId = await send('What can you do?');
    await asked(1);
    // A client that lost the reply sends the command again.
    await switchModel(services(), caller, turnId, chosen, worker.deployment);
    await switchModel(services(), caller, turnId, chosen, worker.deployment);
    resolve();
    await ended(turnId);
    return turnId;
  };

  it('goes on with the model somebody chose', async () => {
    const turnId = await switchDuringAnswer();
    expect([0, 1].map((index) => body(index).model)).toEqual(['gpt-4o', 'gpt-4.1-mini']);
    expect(body(1).tools).toEqual(body(0).tools);
    expect((await rows()).at(-1)).toMatchObject({ content: 'I can write.', model: 'gpt-4.1-mini' });
    await expect(
      switchModel(services(), caller, turnId, { ...chosen, commandId: 'late' }, worker.deployment),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('keeps the model of the answer that was being written', async () => {
    const turnId = await switchDuringAnswer();
    const answers = (await rows()).filter(({ role }) => role === 'assistant');
    const [{ cost }] = await db
      .select({ cost: agentOperations.cost })
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    const used = ['gpt-4o', 'gpt-4.1-mini'];
    expect(answers.map(({ model }) => model)).toEqual(used);
    expect(cost).toMatchObject({ llm: { byModel: used.map((model) => ({ model })) } });
  });

  it('remembers the last model, whatever command arrives again', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    vendor.plan([{ calls: [listSkills], hold: promise }, { text: 'I can write.' }]);
    const turnId = await send('What can you do?');
    await asked(1);
    const last = { ...chosen, commandId: 'switch-2', model: 'gpt-4.1' };
    for (const choice of [chosen, last, chosen])
      await switchModel(services(), caller, turnId, choice, worker.deployment);
    const [operation] = await db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    const { ask } = acceptedTurn(operation as HostOperation)!;
    expect(await openAsk(worker.deployment, turnId, ask!)).toMatchObject({
      chosen: { model: last.model },
    });
    resolve();
    await ended(turnId);
    expect(body(1).model).toBe(last.model);
  });

  it('makes way for who saw it, and goes on for who did not', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    vendor.plan([{ hold: promise, text: 'I can write.' }, { text: 'A poem.' }]);
    const revision = async () => (await branchHead(db, caller, topicId))?.historyRev ?? 0;
    const before = await revision();
    const first = await send('What can you do?');
    await asked(1);
    await expect(send('Stop that.', { historyRev: before })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    const statusOf = async (id: string) =>
      (await db.select().from(agentOperations).where(eq(agentOperations.id, id)))[0].status;
    expect(await statusOf(first)).toBe('running');

    const second = await send('Write something.', { historyRev: await revision() });
    await ended(second);
    expect(await statusOf(first)).toBe('interrupted');
    expect((await rows()).at(-1)).toMatchObject({ content: 'A poem.' });
    resolve();
  });

  it('takes a message in once, and not one that was withdrawn', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    vendor.plan([{ calls: [listSkills], hold: promise }, { text: 'I can write.' }]);
    const turnId = await send('What can you do?');
    await asked(1);
    expect(await steer('steer-1', 'Be brief.')).toMatchObject({ queued: true });
    expect(await steer('steer-1', 'Be brief.')).toMatchObject({ queued: true });
    expect(await steer('steer-2', 'Be long.')).toMatchObject({ queued: true });
    expect((await listFollowUps({ db }, scope)).map(({ id }) => id)).toEqual([
      'steer-1',
      'steer-2',
    ]);
    expect(await withdrawFollowUp({ db }, scope, 'steer-2')).toMatchObject({ removed: true });
    expect((await listFollowUps({ db }, scope)).map(({ id }) => id)).toEqual(['steer-1']);
    resolve();
    await ended(turnId);

    const users = (await rows()).filter(({ role }) => role === 'user');
    expect(users.map(({ content }) => content)).toEqual(['What can you do?', 'Be brief.']);
    const second = vendor.requests[1].body;
    expect(second.split('Be brief.')).toHaveLength(2);
    expect(second).not.toContain('Be long.');
    // Too late, and the message is not sent anew.
    expect(await withdrawFollowUp({ db }, scope, 'steer-1')).toMatchObject({ removed: false });
    expect(await listFollowUps({ db }, scope)).toEqual([]);
  });

  const subAgent = {
    args: { agentId, description: 'Look it up', instruction: 'Look up the color.' },
    id: 'call_1',
    name: 'lobe-agent____callSubAgent',
  };
  const activate = {
    args: { identifiers: ['lobe-agent'] },
    id: 'call_0',
    name: 'lobe-activator____activateTools',
  };

  it('gets the answer of the one sub-agent whose server died while it started it', async () => {
    const attempts: number[] = [];
    const { execute } = ToolHost.prototype;
    const spy = vi.spyOn(ToolHost.prototype, 'execute').mockImplementation(async function* (
      this: ToolHost,
      request,
      signal,
    ) {
      const events = execute.call(this, request, signal);
      if (request.apiName !== 'callSubAgent') return yield* events;
      attempts.push(JSON.parse(request.runtimeJson).step.attempt);
      for await (const event of events) {
        // The sub-agent is stored and runs. Nobody hears of it but the next server.
        if (attempts.length === 1 && event.kind.case !== 'accepted')
          throw new ConnectError('The process that ran the tool is gone', Code.Aborted);
        yield event;
      }
    });
    onTestFinished(() => spy.mockRestore());
    vendor.plan([
      { calls: [activate] },
      { calls: [subAgent] },
      { text: 'The color is red.' },
      { text: 'It is red.' },
    ]);
    const turnId = await send('Which color is it?');
    await ended(turnId);

    expect(attempts).toEqual([1, 2]);
    const runs = await db.select().from(agentOperations).where(eq(agentOperations.userId, userId));
    expect(runs.map(({ parentOperationId, status }) => [parentOperationId, status])).toEqual(
      expect.arrayContaining([
        [null, 'done'],
        [turnId, 'done'],
      ]),
    );
    expect(runs).toHaveLength(2);
    expect(vendor.requests).toHaveLength(4);
    expect(body(3).messages.at(-1)).toMatchObject({
      content: expect.stringContaining('The color is red.'),
      role: 'tool',
    });
    expect((await rows()).at(-1)!.content).toBe('It is red.');
  });

  it('takes the sub-agent it waits for with it when it is stopped', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    vendor.plan([{ calls: [activate] }, { calls: [subAgent] }, { hold: promise, text: 'Red' }]);
    const turnId = await send('What can you do?');
    await asked(3);
    const runs = () => db.select().from(agentOperations).where(eq(agentOperations.userId, userId));
    const child = (await runs()).find(({ parentOperationId }) => parentOperationId === turnId)!;
    expect(child).toMatchObject({
      id: expect.stringMatching(/^op_\d{13}_.+_go_[\da-f]{32}$/),
      status: 'running',
    });

    await new AiAgentService(db, userId).interruptTask({ operationId: turnId, topicId });
    await vi.waitFor(async () => {
      const found = await runs();
      expect(
        found.map(({ status }) => status),
        worker.log.slice(-5).join(''),
      ).toEqual(['interrupted', 'interrupted']);
      expect([...(await kept(turnId)), ...(await kept(child.id))]).toEqual([]);
    }, wait);
    const [thread] = await db.select().from(threads).where(eq(threads.id, child.threadId!));
    expect(thread.status).toBe('cancel');
    const [{ id: callId }] = await db
      .select({ id: messagePlugins.id })
      .from(messagePlugins)
      .where(and(eq(messagePlugins.userId, userId), eq(messagePlugins.toolCallId, 'call_1')));
    const call = (await rows()).find(({ id }) => id === callId)!;
    expect(call.content).toContain('aborted');
    resolve();
  });

  describe('a tool other than a question that always asks', () => {
    const credential = {
      args: { fieldNames: ['TOKEN'], key: 'github-token', name: 'GitHub', type: 'kv-env' },
      id: 'call_1',
      name: 'lobe-creds____requestCredsInput',
    };
    const activate = {
      args: { identifiers: ['lobe-creds'] },
      id: 'call_0',
      name: 'lobe-activator____activateTools',
    };
    const operations = () =>
      db
        .select()
        .from(agentOperations)
        .where(eq(agentOperations.userId, userId))
        .orderBy(asc(agentOperations.createdAt));

    /** Plays it on one engine: the call waits, and the user fills in the form or leaves. */
    const play = async (engine: 'go-v1' | 'legacy', outcome: 'skipped' | 'submitted') => {
      await setUp(engine);
      vendor.plan([{ calls: [activate] }, { calls: [credential] }, { text: 'I can write.' }]);
      const service = new AiAgentService(db, userId);
      const run = {
        agentId,
        appContext: { topicId },
        clientCapabilities: ['go-v1' as const],
        interactiveStart: true,
        trigger: 'chat' as const,
      };
      await service.execAgent({
        ...run,
        prompt: 'What can you do?',
        userInterventionConfig: { approvalMode: 'auto-run' },
      });
      await vi.waitFor(async () => {
        expect((await operations()).at(-1)!.status).toBe('waiting_for_human');
      }, wait);
      const [{ id }] = await db
        .select({ id: messagePlugins.id })
        .from(messagePlugins)
        .where(and(eq(messagePlugins.userId, userId), eq(messagePlugins.toolCallId, 'call_1')));
      await service.execAgent({
        ...run,
        parentMessageId: id,
        prompt: '',
        resumeToolResult: {
          content: outcome === 'submitted' ? 'Credential saved.' : 'User skipped.',
          outcome,
          parentMessageId: id,
          pluginState: outcome === 'submitted' ? { key: 'github-token' } : {},
          toolCallId: 'call_1',
        },
      });
      await vi.waitFor(async () => {
        expect((await operations()).at(-1)!.status).toBe('done');
      }, wait);
      const [plugin] = await db.select().from(messagePlugins).where(eq(messagePlugins.id, id));
      const {
        batchId: _,
        operationId: __,
        ...intervention
      } = (plugin.intervention ?? {}) as Record<string, unknown>;
      return {
        intervention: Object.keys(intervention).length ? intervention.status : undefined,
        request: body(2).messages.at(-1),
        result: (await rows()).find((row) => row.id === id)!.content,
        state: plugin.state,
        status: (await operations()).at(-1)!.status,
      };
    };

    for (const outcome of ['submitted', 'skipped'] as const)
      it(`goes on as before once it is ${outcome}`, async () => {
        const expected = await play('legacy', outcome);
        expect(expected.result).toContain(outcome === 'submitted' ? 'saved' : 'skipped');
        expect(await play('go-v1', outcome)).toEqual(expected);
      });
  });

  describe('an MCP server on the computer of the user', () => {
    const questions = mcpElicitationRouter.createCaller({ userId } as never);
    const mcpServer = {
      args: [
        fileURLToPath(
          new URL(
            '../../../../../../src/libs/mcp/__tests__/fixtures/legacyElicitationStdio.mjs',
            import.meta.url,
          ),
        ),
      ],
      command: process.execPath,
      name: 'asker',
      type: 'stdio' as const,
    };
    const runtime = new DeviceMcpRuntime({
      getMediaUrl: async (key) => key,
      uploadMedia: async () => undefined,
    });
    afterEach(() => void vi.restoreAllMocks());
    afterAll(() => runtime.dispose());

    /** Runs a call as the computer does. Only the way there is left out. */
    const onComputer: typeof deviceGateway.executeMcpCall = async (call) => {
      const elicitation = call.params.elicitation as McpElicitationCall | undefined;
      const { content, state, success } = elicitation
        ? await runProducedMcpCall({
            call: elicitation,
            execute: () =>
              runtime.runTool(mcpServer, call.apiName, call.arguments, {
                interaction: {
                  host: createProducerElicitationHost(elicitation, {
                    requestInput: (input) => questions.legacyRequest(input) as never,
                  }),
                  signal: AbortSignal.timeout(elicitation.deadline - Date.now()),
                },
              }),
            fingerprint: mcpInvocationFingerprint(mcpServer, call.apiName, call.arguments),
            invocations: new McpInvocationRegistry(),
            producerId: randomUUID(),
            scope: 'computer',
            server: { beginProducer: (input) => questions.beginProducer(input) },
          })
        : await runtime.runTool(mcpServer, call.apiName, call.arguments, {});
      return { content, state, success };
    };

    const play = async (engine: 'go-v1' | 'legacy', actions: ('accept' | 'decline')[]) => {
      await setUp(engine);
      await db.insert(userInstalledPlugins).values({
        customParams: { mcp: mcpServer },
        identifier: 'asker',
        manifest: {
          api: [
            { description: 'Asks.', name: 'form', parameters: { properties: {}, type: 'object' } },
          ],
          identifier: 'asker',
          meta: { title: 'Asker' },
        } as never,
        type: 'customPlugin',
        userId,
      });
      await db
        .update(agents)
        .set({ plugins: ['asker'] })
        .where(eq(agents.id, agentId));
      vi.spyOn(deviceGateway, 'isConfigured', 'get').mockReturnValue(true);
      vi.spyOn(deviceTunnel, 'findPersonalMcpDevice').mockResolvedValue({
        clientKinds: ['cli'],
        deviceId: 'computer',
      });
      const sent = vi.spyOn(deviceGateway, 'executeMcpCall').mockImplementation(onComputer);
      sent.mockClear();
      const activate = {
        args: { identifiers: ['asker'] },
        id: 'call_0',
        name: 'lobe-activator____activateTools',
      };
      vendor.plan([
        { calls: [activate] },
        { calls: [{ args: {}, id: 'call_1', name: 'asker____form' }] },
        { text: 'I can write.' },
      ]);
      await new AiAgentService(db, userId).execAgent({
        agentId,
        appContext: { topicId },
        clientCapabilities: ['go-v1'],
        interactiveStart: true,
        prompt: 'What can you do?',
        trigger: 'chat',
        userInterventionConfig: { approvalMode: 'headless' },
      });
      const shown = [];
      for (const action of actions) {
        const [question] = await vi.waitFor(async () => {
          const pending = await questions.pending({ topicId });
          expect(pending).toHaveLength(1);
          expect(pending[0].resolving).toBe(false);
          return pending;
        }, wait);
        const { apiName, identifier, requests, serverName, toolCallId } = question;
        shown.push({ apiName, identifier, requests, serverName, toolCallId });
        const content = { label: `answer ${shown.length}` };
        await questions.resolve({
          itemId: question.id,
          resolutionRequestId: randomUUID(),
          responses: { input: { action, ...(action === 'accept' && { content }) } },
        });
      }
      await asked(3);
      await vi.waitFor(async () => {
        const runs = await db
          .select({ status: agentOperations.status })
          .from(agentOperations)
          .where(eq(agentOperations.userId, userId));
        expect(runs.map(({ status }) => status)).toEqual(['done']);
      }, wait);
      expect(await questions.pending({ topicId })).toEqual([]);
      expect(sent).toHaveBeenCalledOnce();
      return {
        request: body(2).messages.at(-1),
        result: (await rows()).findLast(({ role }) => role === 'tool')!.content,
        shown,
      };
    };

    for (const [name, actions, result] of [
      ['answers', ['accept', 'accept'], 'saved:answer 2'],
      ['declines', ['decline'], 'decline'],
    ] as const)
      it(`asks a user who ${name}`, async () => {
        const expected = await play('legacy', [...actions]);
        expect(expected.result).toBe(result);
        expect(await play('go-v1', [...actions])).toEqual(expected);
      });
  });

  describe('an agent that is mentioned directly', () => {
    const [mentionedId, externalId] = ['agt_mentioned', 'agt_external'];
    const user = { clientCapabilities: ['go-v1'], userId } as never;
    const [chat, run, message] = [
      aiChatRouter.createCaller(user),
      aiAgentRouter.createCaller(user),
      messageRouter.createCaller(user),
    ];
    const settled = () =>
      vi.waitFor(async () => {
        const runs = await db
          .select({ status: agentOperations.status })
          .from(agentOperations)
          .where(eq(agentOperations.userId, userId));
        expect(
          runs.map(({ status }) => status),
          worker.log.slice(-5).join(''),
        ).not.toContain('running');
      }, wait);
    const say = async (prompt: string) => {
      await new AiAgentService(db, userId).execAgent({
        agentId,
        appContext: { topicId },
        clientCapabilities: ['go-v1'],
        interactiveStart: true,
        prompt,
        trigger: 'chat',
        userInterventionConfig: { approvalMode: 'headless' },
      });
    };
    /** Stores the question and the place for the answer, as the client does first. */
    const ask = (id: string, content: string) =>
      chat.sendMessageInServer({
        agentId,
        newAssistantMessage: { agentId: id, ...model },
        newUserMessage: { content },
        topicId,
      });
    const prepare = async (engine: 'go-v1' | 'legacy') => {
      await setUp(engine);
      await db.insert(agents).values([
        {
          ...model,
          chatConfig: { enableAgentMode: true },
          id: mentionedId,
          plugins: [],
          systemRole: 'You name colors.',
          title: 'Colors',
          userId,
        },
        {
          agencyConfig: { heterogeneousProvider: { type: 'claude-code' } },
          id: externalId,
          title: 'Coder',
          // The prompt lists the other agents by the time of their last change.
          updatedAt: new Date('2026-01-01'),
          userId,
        },
      ]);
    };
    /** What both engines have to leave behind, without IDs and times. */
    const outcome = async () => {
      const found = await rows();
      const at = (id: string | null) => found.findIndex((row) => row.id === id);
      const stored = await db.select().from(threads).where(eq(threads.topicId, topicId));
      const runs = await db
        .select()
        .from(agentOperations)
        .where(eq(agentOperations.userId, userId))
        .orderBy(asc(agentOperations.createdAt));
      return {
        messages: found.map(({ agentId, content, parentId, role, threadId }) => ({
          agentId,
          content,
          parent: at(parentId),
          role,
          thread: stored.findIndex(({ id }) => id === threadId),
        })),
        requests: vendor.requests.map(({ body }) =>
          JSON.parse(body.replaceAll(/sent_at time=\\"[^"]+"/g, 'sent_at')),
        ),
        runs: runs.map(({ agentId, parentOperationId, status, threadId, trigger }) => ({
          agentId,
          parentOperationId,
          status,
          thread: stored.findIndex(({ id }) => id === threadId),
          trigger,
        })),
        threads: stored.map(({ agentId, metadata, sourceMessageId, status, title, type }) => ({
          agentId,
          source: at(sourceMessageId),
          status,
          title,
          totalLlmCalls: metadata?.totalLlmCalls,
          totalSteps: metadata?.totalSteps,
          totalTokens: metadata?.totalTokens,
          type,
        })),
      };
    };
    const answered = (threadId: string) =>
      vi.waitFor(async () => {
        const task = await run.getSubAgentTaskStatus({ threadId });
        expect(task.status, JSON.stringify(task)).toBe('completed');
        return task.result!;
      }, wait);
    const mention = async (id: string, content: string) => {
      const pair = await ask(id, content);
      const task = await run.execSubAgentTask({
        agentId: id,
        instruction: content,
        // A window with a provider of its own offers it for any mention.
        llmExecutor: { capabilities: [], clientId: 'window', providers: ['ollama'] },
        llmRelayChannel: buildLlmRelayChannelId(
          userId,
          `${llmRelayChannelScope()}-${randomUUID()}`,
        ),
        parentMessageId: pair.assistantMessageId,
        parentOperationId: 'op_of_the_tab',
        title: content,
        topicId,
      });
      expect(task).toMatchObject({ success: true });
      return { ...task, shownId: pair.assistantMessageId };
    };

    /** Shows the answer in the conversation, as the client does last. */
    const show = (id: string, content: string) =>
      message.update({ agentId, id, topicId, value: { content } });
    /** One engine after the other, with the same script. */
    const compare = async (play: (engine: 'go-v1' | 'legacy') => ReturnType<typeof outcome>) => {
      const expected = await play('legacy');
      expect(await play('go-v1')).toEqual(expected);
      return expected;
    };

    it('answers in a thread of its own, and the conversation goes on after it', async () => {
      const { messages: found, threads: stored } = await compare(async (engine) => {
        await prepare(engine);
        vendor.plan([{ text: 'I can write.' }, { text: 'Red.' }, { text: 'Blue is calm.' }]);
        await say('What can you do?');
        await settled();
        const task = await mention(mentionedId, 'Name a color.');
        expect(task.engine).toBe(engine === 'go-v1' ? engine : undefined);
        const answer = await answered(task.threadId);
        await show(task.shownId, answer);
        await settled();
        await say('And blue?');
        await settled();
        return outcome();
      });
      expect(found.map(({ content, parent, thread }) => [content, parent, thread])).toEqual([
        ['What can you do?', -1, -1],
        ['I can write.', 0, -1],
        ['Name a color.', 1, -1],
        ['Red.', 2, -1],
        ['Name a color.', -1, 0],
        ['Red.', 4, 0],
        ['And blue?', 3, -1],
        ['Blue is calm.', 6, -1],
      ]);
      expect(stored).toMatchObject([{ agentId: mentionedId, source: 3, status: 'completed' }]);
    });

    it('may be asked while the conversation is answered', async () => {
      await compare(async (engine) => {
        await prepare(engine);
        const { promise, resolve } = Promise.withResolvers<void>();
        vendor.plan([
          { calls: [listSkills], hold: promise },
          { text: 'Red.' },
          { text: 'I can write.' },
          { text: 'Blue is calm.' },
        ]);
        await say('What can you do?');
        await asked(1);
        const { shownId, threadId } = await mention(mentionedId, 'Name a color.');
        await show(shownId, await answered(threadId));
        resolve();
        await settled();
        await say('And blue?');
        await settled();
        const { requests, ...left } = await outcome();
        // The previous engine reads the conversation again before each step. A
        // turn goes on with what it has, and the next one sees the rest.
        const [first, mentioned, , next] = requests;
        return { ...left, requests: [first, mentioned, next] };
      });
    });

    it('runs an external agent on the previous engine, and the conversation goes on', async () => {
      await compare(async (engine) => {
        await prepare(engine);
        vendor.plan([{ text: 'Blue is calm.' }]);
        const pair = await chat.sendMessageInServer({
          agentId,
          newAssistantMessage: { agentId: externalId, provider: 'claude-code' },
          newUserMessage: { content: 'Look at the code.' },
          topicId,
        });
        // The desktop runs it in this thread, and stores what it says itself.
        const task = await run.createClientTaskThread({
          agentId: externalId,
          assistantMessage: { provider: 'claude-code' },
          instruction: 'Look at the code.',
          parentMessageId: pair.assistantMessageId,
          title: 'Look at the code.',
          topicId,
        });
        const { threadId } = task;
        await message.createMessage({
          agentId: externalId,
          content: 'It is fine.',
          parentId: task.assistantMessageId,
          role: 'assistant',
          threadId,
          topicId,
        });
        await run.updateClientTaskThreadStatus({
          completionReason: 'done',
          resultContent: 'It is fine.',
          threadId,
        });
        await say('And blue?');
        await settled();
        return outcome();
      });
    });

    /** Queued in the database, so that no computer has to take it. */
    const hostExternal = () => {
      const hosted = { delivery: 'inbox', externalAgentId: 'dot', type: 'external' };
      return db
        .update(agents)
        .set({
          agencyConfig: { heterogeneousProvider: hosted as never },
          updatedAt: new Date('2026-01-01'),
        })
        .where(eq(agents.id, externalId));
    };
    /** What the computer of an external agent reports. */
    const reports = ({
      assistantMessageId,
      operationId,
    }: {
      assistantMessageId: string;
      operationId: string;
    }) => {
      const external = new HeterogeneousAgentService(db, userId);
      const run = {
        agentType: 'claude-code' as const,
        assistantMessageId,
        operationId,
        topicId,
      };
      return {
        ends: () => external.heteroFinish({ ...run, result: 'success' }),
        says: (content: string) =>
          external.heteroIngest({
            ...run,
            events: [
              {
                data: { chunkType: 'text', content },
                operationId,
                stepIndex: 0,
                timestamp: Date.now(),
                type: 'stream_chunk',
              },
            ],
          }),
      };
    };

    it('runs an external agent that reports to the server, and the conversation goes on', async () => {
      await compare(async (engine) => {
        await prepare(engine);
        await hostExternal();
        vendor.plan([{ text: 'I can write.' }, { text: 'Blue is calm.' }]);
        await say('What can you do?');
        await settled();
        const task = await mention(externalId, 'Look at the code.');
        expect(task.engine).toBeUndefined();
        await reports(task).says('It is fine.');
        await reports(task).ends();
        await show(task.shownId, await answered(task.threadId));
        await say('And blue?');
        await settled();
        return outcome();
      });
    });

    it('lets an external agent go on in its thread while the conversation is answered', async () => {
      await compare(async (engine) => {
        await prepare(engine);
        await hostExternal();
        const { promise, resolve } = Promise.withResolvers<void>();
        vendor.plan([{ hold: promise, text: 'I can write.' }]);
        const task = await mention(externalId, 'Look at the code.');
        await reports(task).says('It is fine.');
        await reports(task).ends();
        await show(task.shownId, await answered(task.threadId));
        await say('What can you do?');
        await asked(1);

        const more = await new AiAgentService(db, userId).execAgent({
          agentId: externalId,
          appContext: { threadId: task.threadId, topicId },
          clientCapabilities: ['go-v1'],
          interactiveStart: true,
          prompt: 'And the tests?',
          trigger: 'chat',
        });
        await reports(more).says('They pass.');
        await reports(more).ends();
        expect((await rows()).map(({ content }) => content)).toContain('They pass.');
        resolve();
        await settled();
        return outcome();
      });
    });

    // legacyTurnGuard.test.ts has every rule. This is what the requests do beside a real turn.
    describe('a client that runs its rounds itself', () => {
      const older = { userId } as never;
      const [oldChat, oldRun] = [
        aiChatRouter.createCaller(older),
        aiAgentRouter.createCaller(older),
      ];
      const question = {
        agentId,
        newAssistantMessage: model,
        newUserMessage: { content: 'Name a color.' },
        topicId,
      };
      const runMentioned = (parentMessageId: string) =>
        oldRun.createClientTaskThread({
          agentId: mentionedId,
          instruction: 'Name a shape.',
          parentMessageId,
          topicId,
        });
      const stored = async () => ({
        messages: await rows(),
        threads: await db.select().from(threads).where(eq(threads.topicId, topicId)),
        topic: (await db.select().from(topics).where(eq(topics.id, topicId)))[0],
      });
      const metadata = async () => (await stored()).topic.metadata;

      it('takes a round between two turns, and the next turn reads it', async () => {
        await prepare('go-v1');
        vendor.plan([{ text: 'I can write.' }, { text: 'Blue is calm.' }]);
        await say('What can you do?');
        await settled();
        expect(await metadata()).toHaveProperty('turnBranch');

        const pair = await oldChat.sendMessageInServer(question);
        await message.update({
          agentId,
          id: pair.assistantMessageId,
          topicId,
          value: { content: 'Red.' },
        });
        expect(await metadata()).toMatchObject({ harness: 'go-v1' });

        await say('And blue?');
        await settled();
        const [, next] = await db
          .select({ id: agentOperations.id, status: agentOperations.status })
          .from(agentOperations)
          .where(eq(agentOperations.userId, userId))
          .orderBy(asc(agentOperations.createdAt));
        expect(isGoOperation(next.id)).toBe(true);
        expect(next.status).toBe('done');
        const said = body(1).messages.map(({ content }: { content: unknown }) =>
          JSON.stringify(content),
        );
        const at = ['I can write.', 'Name a color.', 'Red.', 'And blue?'].map((text) =>
          said.findIndex((content: string) => content.includes(text)),
        );
        expect(at).not.toContain(-1);
        expect(at).toEqual(at.toSorted((a, b) => a - b));

        // An agent that it runs in a thread may write there now as well.
        expect(await metadata()).toHaveProperty('turnBranch');
        const { threadId } = await runMentioned((await rows()).at(-1)!.id);
        expect((await stored()).threads).toMatchObject([{ agentId: mentionedId, id: threadId }]);
        expect(await metadata()).toMatchObject({ harness: 'go-v1' });
      });

      it('is sent to the gateway when it knows how, before anything is written', async () => {
        await prepare('go-v1');
        vendor.plan([{ text: 'I can write.' }]);
        await say('What can you do?');
        await settled();
        const before = await stored();
        const userMessageId = 'msg_namedByTheClient';
        await expect(
          chat.sendMessageInServer({
            ...question,
            newUserMessage: { ...question.newUserMessage, id: userMessageId },
          }),
        ).rejects.toMatchObject({
          cause: {
            data: {
              agentId,
              code: 'GATEWAY_REQUIRED',
              engine: 'go-v1',
              topicId,
              userMessageId,
              writeAccepted: false,
            },
          },
          code: 'PRECONDITION_FAILED',
        });
        expect(await stored()).toEqual(before);
      });

      it('has to wait for the turn that is not over, and writes nothing', async () => {
        await prepare('go-v1');
        const { promise, resolve } = Promise.withResolvers<void>();
        vendor.plan([{ hold: promise, text: 'I can write.' }]);
        await say('What can you do?');
        await asked(1);
        // The turn itself still writes, so this compares what a client could have added.
        const kept = async () => {
          const { messages: found, threads: own } = await stored();
          const branch = await branchHead(db, caller, topicId);
          return { branch, ids: found.map(({ id }) => id), own };
        };
        const before = await kept();
        expect(before.branch?.activeTurnId).toBeTruthy();
        const refused = { code: 'PRECONDITION_FAILED', message: roundUnderWayMessage };
        await expect(oldChat.sendMessageInServer(question)).rejects.toMatchObject(refused);
        await expect(runMentioned(before.ids.at(-1)!)).rejects.toMatchObject(refused);
        expect(await kept()).toEqual(before);

        resolve();
        await settled();
        expect((await rows()).map(({ content }) => content)).toEqual([
          'What can you do?',
          'I can write.',
        ]);
        await expect(oldChat.sendMessageInServer(question)).resolves.toBeDefined();
      });
    });

    it('can be the first one that a new conversation asks', async () => {
      await prepare('go-v1');
      const chatConfig = { enableAgentMode: true, newTopicHarness: 'go-v1' as const };
      await db.update(agents).set({ chatConfig }).where(eq(agents.id, agentId));
      const { topicId: created } = await chat.sendMessageInServer({
        agentId,
        newAssistantMessage: { agentId: mentionedId, ...model },
        newTopic: { title: 'New' },
        newUserMessage: { content: 'Name a color.' },
      });
      const [topic] = await db.select().from(topics).where(eq(topics.id, created));
      expect(topic.metadata?.harness).toBe('go-v1');
    });
  });

  it('ends and leaves nothing behind when its conversation is deleted', async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    const store = services().stores.shared;
    registerTurnDeletion(async (tx, deleted) => {
      await noteDeleted(tx, deleted, {
        deploymentId: worker.deployment.AGENT_RUNTIME_DEPLOYMENT_ID,
        store,
      });
    });
    vendor.plan([{ calls: [listSkills], hold: promise }, { text: 'I can write.' }]);
    const turnId = await send('What can you do?');
    await asked(1);
    expect(await kept(turnId)).not.toEqual([]);

    await new TopicModel(db, userId).delete(topicId);
    await vi.waitFor(async () => {
      await drainDeleted(services());
      expect(await kept(turnId), worker.log.slice(-5).join('')).toEqual([]);
    }, wait);
    resolve();
    await new Promise((done) => setTimeout(done, 1000));
    expect(vendor.requests).toHaveLength(1);
    expect(await kept(turnId)).toEqual([]);
    expect(await store.claim('turn:deleted', 10, 1)).toEqual([]);
    const [operation] = await db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    expect(operation).toMatchObject({
      completedAt: expect.any(Date),
      status: 'interrupted',
      topicId: null,
    });
  });
});
