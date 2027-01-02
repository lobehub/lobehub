// @vitest-environment node
import { create, toJsonString } from '@bufbuild/protobuf';
import { SourceCheck_By } from '@lobechat/proto/agent-runtime/input';
import {
  GetViewResponseSchema,
  type StartRequest,
  StartRequestSchema,
} from '@lobechat/proto/agent-runtime/turn';
import { RequestTrigger } from '@lobechat/types';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as firstRequest from '@/business/server/agent-run/agentRuntimeFirstRequest';
import * as sourceCheck from '@/business/server/agent-run/agentRuntimeSourceCheck';
import { getTestDB } from '@/database/core/getTestDB';
import { AgentDocumentModel, PolicyLoad } from '@/database/models/agentDocuments';
import {
  agentOperations,
  agents,
  agentsFiles,
  agentShares,
  files,
  messages,
  topics,
} from '@/database/schemas';
import type { InternalExecAgentParams } from '@/server/services/aiAgent/types';
import { deviceGateway } from '@/server/services/deviceGateway';
import { redisService } from '@/server/services/redis';

import { openToolRuntime } from '../host/runtime';
import { type AcceptedTurn, restart } from './launch';
import { agentId, filesId, sandboxed, startsOf, topicId, userId } from './request.testHelper';

const { deployment, getView, onlineDevices, start } = vi.hoisted(() => {
  vi.setConfig({ testTimeout: 30_000 });
  vi.stubEnv('FEATURE_FLAGS', '+dashboard');
  vi.stubEnv('REDIS_URL', process.env.STEER_QUEUE_REAL_REDIS_URL);
  vi.stubEnv('S3_ACCESS_KEY_ID', 'test');
  vi.stubEnv('S3_BUCKET', 'test');
  vi.stubEnv('S3_ENDPOINT', 'http://127.0.0.1:9');
  vi.stubEnv('S3_SECRET_ACCESS_KEY', 'test');
  vi.stubEnv('REDIS_PREFIX', 'start-again-' + crypto.randomUUID());
  process.env.KEY_VAULTS_SECRET = 'ICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA=';
  return {
    deployment: {
      AGENT_RUNTIME_DEPLOYMENT_ID: 'request',
      AGENT_RUNTIME_GATEWAY_URL: 'http://127.0.0.1:9',
      AGENT_RUNTIME_SERVICE_TOKEN: 's'.repeat(32),
      AGENT_RUNTIME_WORKER_URL: 'http://127.0.0.1:9',
    },
    getView: vi.fn(),
    onlineDevices: [] as unknown[],
    start: vi.fn(),
  };
});
vi.mock('@/business/server/agent-share/runtime', async () =>
  (await import('./shareSlot.testHelper')).shareRuntimeSlot(),
);
vi.mock('@/business/server/agent-share/gate', async () =>
  (await import('@/server/services/aiAgent/shareGate/testSlots')).shareGateSlot(),
);
vi.mock('@/business/server/resolveExecutionModel', () => ({
  resolveExecutionModelId: vi.fn(async ({ model }) => model),
}));
vi.mock('@/server/modules/GoAgentRuntime/configuration', async (original) => ({
  ...(await original<object>()),
  readGoAgentRuntimeDeployment: () => deployment,
  requireGoAgentRuntimeDeployment: () => deployment,
}));
vi.mock('@/server/services/agentSignal', () => ({
  enqueueAgentSignalSourceEvent: vi.fn(async () => {}),
}));
vi.mock('@/server/services/agentSpace', () => ({ scheduleAgentSpaceMigration: vi.fn() }));
vi.mock('@/server/services/deviceGateway/scopedDevices', async (original) => ({
  ...(await original<object>()),
  getScopedOnlineDevices: async () => onlineDevices,
}));
vi.mock('@/server/services/market/listCredentialFacts', () => ({
  listCredentialFacts: vi.fn(async () => []),
}));
vi.mock('@/server/utils/scheduleAfterResponse', async (original) => ({
  ...(await original<object>()),
  afterUnscoped: vi.fn(),
}));
vi.mock('./conversation', { spy: true });
vi.mock('../turn/client', async (original) => ({
  ...(await original<object>()),
  turnClient: () => ({ getView, start }),
}));

const db = await getTestDB();
const { begin, clean, operationOf, seed, upload } = startsOf(db, start);

beforeEach(async () => {
  vi.clearAllMocks();
  getView.mockImplementation(async () => create(GetViewResponseSchema, {}));
  await seed();
});
afterEach(async () => {
  onlineDevices.length = 0;
  vi.restoreAllMocks();
  await clean();
});

describe('a turn started again', () => {
  /** What was asked, with the sealed parts opened: every sealing differs. */
  const asked = async (request: StartRequest) => {
    const { context, ...rest } = JSON.parse(toJsonString(StartRequestSchema, request));
    const { firstMessagesJson, materialsJson, ...others } = context;
    const { toolRun, ...materials } = JSON.parse(materialsJson);
    const { snapshot } = materials.sandbox;
    if (snapshot) {
      // It says when it was taken, and holds its facts in the order they were
      // found, which no request shows.
      const { takenAt: _, ...facts } = snapshot;
      materials.sandbox.snapshot = Object.fromEntries(
        Object.keys(facts)
          .sort()
          .map((name) => [name, facts[name]]),
      );
    }
    const { run } = await openToolRuntime(
      deployment,
      request.turnId,
      JSON.stringify({ run: toolRun, step: { mode: 'single', model: 'm', provider: 'p' } }),
    );
    const { sealed } = rest.route.credential;
    expect(sealed).toBeTruthy();
    delete rest.route.credential;
    delete rest.compression.summaryRoute?.credential;
    return {
      ...rest,
      context: { ...others, firstMessages: JSON.parse(firstMessagesJson || 'null'), materials },
      run,
    };
  };
  const cases: Record<string, () => Promise<Partial<InternalExecAgentParams> | void>> = {
    'a message': async () => {},
    'a message with context of its sender': async () => ({
      additionalContexts: [
        {
          content: { text: 'The page shows 6 x 7.', type: 'text' },
          placement: 'virtual_tail',
          wrapper: { tag: 'page' },
        },
      ],
      clientIp: '192.0.2.1',
      instructions: 'Answer in French.',
      maxSteps: 7,
      userAgent: 'Browser/1',
      userInterventionConfig: { allowList: ['a/b'], approvalMode: 'allow-list' },
    }),
    'an instruction no message holds': async () => {
      const [{ id }] = await db
        .insert(messages)
        .values({ agentId, content: 'What is 1 + 1?', role: 'user', topicId, userId })
        .returning({ id: messages.id });
      return {
        ephemeralUserMessage: 'Answer the user.',
        parentMessageId: id,
        suppressUserMessage: true,
      };
    },
    'a message with files, in a conversation with some': async () => {
      await upload('first.txt');
      await db
        .update(messages)
        .set({ content: 'My files', threadId: null })
        .where(eq(messages.id, filesId));
      const named = {
        fileType: 'image/png',
        name: 'new.png',
        size: 1,
        url: 'https://files.example.com/new.png',
        userId,
      };
      const [{ id }] = await db.insert(files).values(named).returning({ id: files.id });
      return { fileIds: [id] };
    },
    'a message to an agent with documents and files': async () => {
      await new AgentDocumentModel(db, userId).create(agentId, 'rules.md', 'Be brief.', {
        policyLoad: PolicyLoad.ALWAYS,
      });
      await new AgentDocumentModel(db, userId).create(agentId, 'notes.md', 'Notes', {
        policyLoad: PolicyLoad.PROGRESSIVE,
      });
      await upload('first.txt');
      const fileId = 'file_start_request_first.txt';
      await db.insert(agentsFiles).values({ agentId, enabled: true, fileId, userId });
    },
    'a message that has to be answered at once': async () => ({ maxLlmCalls: 1 }),
    'a message to an agent with a sandbox': async () => {
      await upload('first.txt');
      await db.update(agents).set(sandboxed).where(eq(agents.id, agentId));
    },
    'a message to an agent on a device': async () => {
      vi.spyOn(deviceGateway, 'isConfigured', 'get').mockReturnValue(true);
      onlineDevices.push({ deviceId: 'dev-1', online: true });
      const agencyConfig = { boundDeviceId: 'dev-1', executionTarget: 'device' as const };
      await db.update(agents).set({ agencyConfig }).where(eq(agents.id, agentId));
    },
    'a message for a sub-agent': async () => ({ appContext: { isSubAgent: true, topicId } }),
    'the message of a visitor': async () => {
      await db
        .update(topics)
        .set({ senderId: userId, trigger: RequestTrigger.AgentShare })
        .where(eq(topics.id, topicId));
      const shareConfig = { allowReadMemory: false, toolGrants: [] };
      const [{ shareId }] = await db
        .insert(agentShares)
        .values({ agentId, shareConfig, visibility: 'link' })
        .returning({ shareId: agentShares.id });
      const gate = { agentId, canUseDevice: false, shareConfig, shareId };
      return {
        shareGate: { ...gate, visitorUserId: userId } as never,
        trigger: RequestTrigger.AgentShare,
      };
    },
  };

  it.each(Object.entries(cases))('asks the same as before, for %s', async (_name, prepare) => {
    const params = (await prepare()) ?? {};
    const { operation, request } = await begin(params, { enableAgentMode: true }, {}, params);
    const age = (minutes: number) =>
      db
        .update(agentOperations)
        .set({ createdAt: new Date(Date.now() - minutes * 60_000) })
        .where(eq(agentOperations.id, operation.id));
    start.mockClear();
    await age(1);
    await restart(db, operation.id, deployment);
    expect(start).not.toHaveBeenCalled();
    await age(3);
    await restart(db, operation.id, deployment);
    expect(start).toHaveBeenCalledOnce();
    expect(await asked(start.mock.calls[0][0])).toEqual(await asked(request));
  });

  /** The request of a turn that this server collects again, `minutes` after it was accepted. */
  const again = async (operationId: string, turn?: Partial<AcceptedTurn>) => {
    const { metadata } = await operationOf(operationId);
    await db
      .update(agentOperations)
      .set({
        createdAt: new Date(Date.now() - 3 * 60_000),
        metadata: { ...metadata, turn: { ...(metadata!.turn as AcceptedTurn), ...turn } },
      })
      .where(eq(agentOperations.id, operationId));
    start.mockClear();
    getView.mockClear();
    await restart(db, operationId, deployment);
    expect(start).toHaveBeenCalledOnce();
    return {
      reads: getView.mock.calls.filter(([{ snapshotIds }]) => snapshotIds?.length).length,
      request: start.mock.calls[0][0] as StartRequest,
    };
  };

  describe('for an engine that builds the first model request', () => {
    it.each(Object.entries(cases))(
      'has the same to build it from, for %s',
      async (_name, prepare) => {
        const past = { invocationId: 'msg_start_past', sourceIds: [] as string[] };
        vi.spyOn(redisService.contextReplay, 'getMany').mockImplementation(async (_user, ids) => ({
          // The previous engine answered this one.
          snapshots: Object.fromEntries(
            ids.filter((id) => id === past.invocationId).map((id) => [id, past as never]),
          ),
          storeFailed: false,
        }));
        const at = { agentId, topicId, userId };
        const [askedAt, answeredAt] = [60_000, 59_000].map((ago) => new Date(Date.now() - ago));
        await db.insert(messages).values([
          { ...at, content: 'Before', createdAt: askedAt, id: 'msg_start_question', role: 'user' },
          {
            ...at,
            content: 'Yes',
            createdAt: answeredAt,
            id: 'msg_start_past',
            parentId: 'msg_start_question',
            role: 'assistant',
          },
        ]);
        const params = (await prepare()) ?? {};
        const [{ agencyConfig, plugins }] = await db
          .select()
          .from(agents)
          .where(eq(agents.id, agentId));
        const { operation } = await begin(
          params,
          { enableAgentMode: true },
          { agencyConfig, plugins },
          params,
        );
        vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
        try {
          const host = await again(operation.id);
          const engine = await again(operation.id, { firstRequestBy: 'engine' });
          const [byHost, byEngine] = [await asked(host.request), await asked(engine.request)];

          expect(byHost.context.firstMessages.length).toBeGreaterThan(0);
          expect(host.request.context).toMatchObject({ fresh: false });
          expect(engine.request.context).toMatchObject({ firstMessagesJson: '', fresh: true });
          // The engine reads its own snapshots by itself.
          expect(host.reads).toBeGreaterThan(params.shareGate ? -1 : 0);
          expect(engine.reads).toBe(0);
          // Everything else is the same to the last byte, in the same order.
          const rest = ({
            context: { firstMessages: _, fresh: _fresh, ...context },
            ...own
          }: any) => JSON.stringify({ ...own, context });
          expect(rest(byEngine)).toBe(rest(byHost));
          if (!params.shareGate) expect(rest(byEngine)).toContain('snapshotsJson');
        } finally {
          vi.useRealTimers();
        }
      },
    );

    it.each([true, false])('stays as it was when the turn was accepted (%s)', async (byEngine) => {
      const setting = vi.spyOn(firstRequest, 'isFirstRequestLeftToAgentRuntime');
      setting.mockResolvedValue(byEngine);
      const { operation, request } = await begin();
      expect(request.context!.fresh).toBe(byEngine);
      expect(request.context!.firstMessagesJson === '').toBe(byEngine);

      setting.mockResolvedValue(!byEngine);
      expect((await again(operation.id)).request.context!.fresh).toBe(byEngine);
      expect(setting).toHaveBeenCalledOnce();
    });

    it('is off unless somebody turns it on', async () => {
      const { operation, request } = await begin();
      expect(request.context).toMatchObject({ fresh: false });
      expect(operation.metadata!.turn).not.toHaveProperty('firstRequestBy');
    });
  });

  describe('judging what a turn may still read', () => {
    it.each([
      ['compared', SourceCheck_By.HOST_COMPARED, 'host'],
      ['engine', SourceCheck_By.ENGINE, 'compared'],
    ] as const)('stays as it was when the turn was accepted (%s)', async (said, by, later) => {
      const setting = vi.spyOn(sourceCheck, 'agentRuntimeSourceCheck');
      setting.mockResolvedValue(said);
      const { operation, request } = await begin();
      expect(request.context!.sourceCheck).toMatchObject({ agentId: operation.agentId, by });

      setting.mockResolvedValue(later);
      expect((await again(operation.id)).request.context!.sourceCheck).toMatchObject({ by });
      expect(setting).toHaveBeenCalledOnce();
    });

    it.each([true, false])(
      'hands over what decides for the visitor of a share (memory: %s)',
      async (allowReadMemory) => {
        vi.spyOn(sourceCheck, 'agentRuntimeSourceCheck').mockResolvedValue('engine');
        await db
          .update(topics)
          .set({ senderId: userId, trigger: RequestTrigger.AgentShare })
          .where(eq(topics.id, topicId));
        const shareConfig = { allowReadMemory, toolGrants: [] };
        const [{ shareId }] = await db
          .insert(agentShares)
          .values({ agentId, shareConfig, visibility: 'link' })
          .returning({ shareId: agentShares.id });
        const params = {
          shareGate: { agentId, canUseDevice: false, shareConfig, shareId, visitorUserId: userId },
          trigger: RequestTrigger.AgentShare,
        } as never;
        const { request } = await begin(params, { enableAgentMode: true }, {}, params);
        expect(request.context!.sourceCheck).toMatchObject({ agentId, by: SourceCheck_By.ENGINE });
        expect(request.scope).toMatchObject({
          topicId,
          visitor: { agentId, allowReadMemory, shareId, userId },
        });
      },
    );

    it('is left to this server unless somebody says otherwise', async () => {
      const { operation, request } = await begin();
      expect(request.context!.sourceCheck).toBeUndefined();
      expect(operation.metadata!.turn).not.toHaveProperty('sourceCheckBy');
    });
  });
});
