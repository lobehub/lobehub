import './runtime.testHelper';

import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

import { clone, create, toBinary } from '@bufbuild/protobuf';
import { Code } from '@connectrpc/connect';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import {
  agentOperations,
  agents,
  aiModels,
  aiProviders,
  messages,
  users,
} from '@/database/schemas';
import { SyncRequestSchema } from '@/server/modules/AgentLoop/proto/control_pb';
import { SaveProgressRequestSchema } from '@/server/modules/AgentLoop/proto/dispatch_pb';
import {
  ModelMessageSchema,
  StreamModelRequestSchema,
} from '@/server/modules/AgentLoop/proto/loop_pb';
import { RouteSchema } from '@/server/modules/AgentLoop/proto/plan_pb';
import { KeyVaultsGateKeeper } from '@/server/modules/KeyVaultsEncrypt';
import { resolveProviderResponseApiMode } from '@/server/modules/ModelRuntime';

import { ClientRelayUnavailable, rethrowLoopAdmissionError } from './admissionError';
import { finalizeAttempt } from './attempts';
import { connection, records } from './execution';
import { modelRequests } from './execution/modelRequests';
import { submitCommand } from './inbox';
import { streamModel } from './modelAdapter';
import { payloadFor, releasePrefix } from './modelInput';
import { resolveRoute, storePlan } from './plan';
import { readLaunch } from './planProjection';
import { saveProgress } from './progress';
import { PlanChanged } from './sources';
import { attemptIdFor } from './state';
import { readPlan, withLockedTurn, writeState } from './transaction';
import {
  acquireRequest,
  createAdmissionFixture,
  createTurnFixture,
  runtimeFixture,
  workerProfile,
} from './turnFixture';
import { TurnStore } from './turnStore';

vi.mock('./capabilities', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  negotiate: vi.fn(async () =>
    workerProfile([
      'turn.v1',
      'sync.v1',
      'park.v1',
      'view.v1',
      'switch.v1',
      'context.v1',
      'trace.v1',
    ]),
  ),
}));
vi.mock('@/server/utils/scheduleAfterResponse', () => ({ afterUnscoped: vi.fn() }));
const relay = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/server/featureFlags', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getServerFeatureFlagsStateFromRuntimeConfig: async () => ({ enableLlmRelay: relay.enabled }),
}));

const db = await getTestDB();
const userId = 'loop-channel-user';
const agentId = 'loop-channel-agent';
const model = 'logical';
const provider = 'anthropic';
const deployment = {
  LOOP_DEPLOYMENT_ID: 'test',
  LOOP_ENABLED_AGENTS: [agentId],
  LOOP_ENABLED_USERS: [userId],
  LOOP_GATEWAY_JWT_SECRET: 'g'.repeat(32),
  LOOP_GATEWAY_URL: 'http://localhost:10001',
  LOOP_SERVICE_TOKEN: 's'.repeat(32),
  LOOP_WORKER_URL: 'http://localhost:10002',
};
const store = new TurnStore(db, deployment);
const send = createAdmissionFixture(
  db,
  deployment,
  userId,
  agentId,
  'tpc_loop_channel',
  'msg_loop_channel_user',
  'msg_loop_channel_reply',
  { model, provider },
);
const fixture = createTurnFixture({ db, deployment, send, store, userId });
const synthetic = () => randomBytes(28).toString('hex');
const credential = synthetic();
const endpoint = 'https://' + synthetic() + '.invalid';

async function seal(apiKey = credential, baseURL = endpoint) {
  const gate = await KeyVaultsGateKeeper.initWithEnvKey();
  return gate.encrypt(JSON.stringify({ apiKey, baseURL }));
}

beforeEach(async () => {
  relay.enabled = false;
  vi.stubEnv('KEY_VAULTS_SECRET', randomBytes(32).toString('base64'));
  await db.insert(users).values({ id: userId });
  await db.insert(agents).values({ id: agentId, userId, chatConfig: { newTopicHarness: 'go-v1' } });
  await db.insert(aiModels).values({
    id: model,
    providerId: provider,
    userId,
    enabled: true,
    abilities: { reasoning: true, functionCall: true },
  });
  await db
    .insert(aiProviders)
    .values({ id: provider, userId, enabled: true, keyVaults: await seal() });
});
afterEach(async () => {
  await db.delete(agentOperations).where(eq(agentOperations.userId, userId));
  await db.delete(users).where(eq(users.id, userId));
  vi.unstubAllEnvs();
});

describe('provider channel isolation', () => {
  it.each(['sealed', 'lost'])(
    'applies only scheduler-accepted route switches after a %s reply',
    async (mode) => {
      const next = 'second-model';
      await db.insert(aiModels).values({
        id: next,
        providerId: provider,
        userId,
        enabled: true,
        abilities: { reasoning: true, functionCall: true },
      });
      const { acquired, request, turnId } = await fixture();
      const client = connection(db).dispatch;
      const append = client.append.bind(client);
      const head = runtimeFixture.heads.get(turnId)!;
      if (mode === 'sealed') head.phase = 'committing';
      const lost = vi.spyOn(client, 'append').mockImplementationOnce(async (input) => {
        const reply = await append(input);
        if (mode === 'lost') throw new Error('lost reply');
        return reply;
      });
      try {
        await expect(
          withLockedTurn(db, deployment, turnId, (turn) =>
            submitCommand(
              turn,
              { kind: 'switch', commandId: 'switch-now', model: next, provider },
              userId,
            ),
          ),
        ).rejects.toThrow();
        expect((await readLaunch(db, turnId)).plan.route?.model).toBe(model);
        if (mode === 'sealed') {
          expect(head.latestSwitch).toBeUndefined();
          return;
        }
        await expect(store.dispatch(request)).rejects.toBeInstanceOf(PlanChanged);
        expect(await modelRequests(db, turnId)).toHaveLength(0);
        const response = await store.sync(
          create(SyncRequestSchema, {
            workerId: 'worker',
            turnId,
            epoch: acquired.epoch,
            historyRev: acquired.historyRev,
            lastApplied: 2n,
            versions: acquired.plan!.versions,
          }),
        );
        expect(response.plan?.route?.model).toBe(next);
        expect((await readLaunch(db, turnId)).plan.route?.model).toBe(next);
      } finally {
        lost.mockRestore();
      }
    },
  );
  it('declines client-only relay before accepting a turn or creating a billable attempt', async () => {
    relay.enabled = true;
    await db.update(aiProviders).set({ fetchOnClient: true }).where(eq(aiProviders.userId, userId));
    const error = await send()
      .then(() => undefined)
      .catch(rethrowLoopAdmissionError)
      .catch((reason: Error & { code: string }) => reason);
    expect(error?.code).toBe('PRECONDITION_FAILED');
    expect(error?.message.includes('server-side model')).toBe(true);
    expect([credential, endpoint].some((secret) => error?.message.includes(secret))).toBe(false);
    const rows = await db
      .select({ id: agentOperations.id })
      .from(agentOperations)
      .where(eq(agentOperations.userId, userId));
    expect(rows).toHaveLength(0);
  });

  it('checks relay eligibility again before dispatch even when only the user flag changed', async () => {
    await db.update(aiProviders).set({ fetchOnClient: true }).where(eq(aiProviders.userId, userId));
    const { request, turnId } = await fixture();
    relay.enabled = true;
    const frames = await Array.fromAsync(
      streamModel(db, store, request, new AbortController().signal),
    );
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      complete: true,
      finishReason: 'error',
      evidence: {
        digest: request.planDigest,
        disposition: 'not_sent',
        errorClass: 'client_relay_unavailable',
      },
    });
    const rows = await modelRequests(db, turnId);
    expect(rows).toHaveLength(0);
  });

  it('does not bypass relay eligibility while draining a turn accepted without a plan', async () => {
    const { operationId: turnId } = await send();
    await withLockedTurn(db, deployment, turnId, (turn) =>
      writeState(turn, { ...turn.state, branchId: undefined }),
    );
    const claim = acquireRequest(turnId);
    const acquired = await store.acquire(claim);
    expect(acquired.plan).toBeUndefined();
    const request = create(StreamModelRequestSchema, {
      attemptId: attemptIdFor(claim.claimId),
      epoch: acquired.epoch,
      messages: acquired.messages,
      model: acquired.model,
      provider: acquired.provider,
      systemRole: acquired.systemRole,
      turnId,
    });
    await db.update(aiProviders).set({ fetchOnClient: true }).where(eq(aiProviders.userId, userId));
    relay.enabled = true;
    const blocked = await store.dispatch(request).then(
      () => false,
      (error) => error instanceof ClientRelayUnavailable,
    );
    expect(blocked).toBe(true);
    await expect(
      streamModel(db, store, request, new AbortController().signal).next(),
    ).rejects.toMatchObject({ rawMessage: 'CLIENT_RELAY_UNAVAILABLE' });
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      expect(turn.state.phase).toBe('claimed');
    });
  });

  it('applies the shared client defaults to endpoint-only channels and configured local proxies', async () => {
    relay.enabled = true;
    await db
      .update(aiProviders)
      .set({ fetchOnClient: false, keyVaults: await seal('') })
      .where(eq(aiProviders.userId, userId));
    const blocked = (id: string, shareVisitor = false) =>
      resolveRoute(db, { userId, shareVisitor }, id, model).then(
        () => false,
        (error) => {
          if (!(error instanceof ClientRelayUnavailable)) throw error;
          return true;
        },
      );
    expect(await blocked(provider)).toBe(true);
    expect(await blocked(provider, true)).toBe(false);
    vi.stubEnv('OLLAMA_PROXY_URL', '');
    expect(await blocked('ollama')).toBe(true);
    vi.stubEnv('OLLAMA_PROXY_URL', endpoint);
    expect(await blocked('ollama')).toBe(false);
    expect(await blocked('lobehub')).toBe(false);
  });

  it.each([false, true])(
    'compares consecutive successful provider calls after explicit rejection=%s without persisting private wire data',
    async (rejectSampling) => {
      const received: Buffer[] = [];
      const server = createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk);
        received.push(Buffer.concat(chunks));
        if (rejectSampling && JSON.parse(received.at(-1)!.toString()).temperature !== undefined) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              error: {
                code: 'unsupported_parameter',
                type: 'invalid_request_error',
                param: 'temperature',
                message: "Unsupported parameter: 'temperature'.",
              },
            }),
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const sendChunk = (delta: object, finish: string | null, usage?: object) => {
          const chunk = {
            id: 'chatcmpl-' + received.length,
            object: 'chat.completion.chunk',
            model: 'gpt-4o',
            created: 1,
            choices: [{ delta, finish_reason: finish, index: 0 }],
            usage,
          };
          res.write('data: ' + JSON.stringify(chunk) + '\n\n');
        };
        sendChunk({ role: 'assistant', content: 'answer' }, null);
        sendChunk({}, 'stop', {
          prompt_tokens: 3,
          completion_tokens: 1,
          total_tokens: 4,
          ...(received.length === 2 && { prompt_tokens_details: { cached_tokens: 0 } }),
        });
        res.end('data: [DONE]\n\n');
      });
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('local socket unavailable');
      const local = 'http://127.0.0.1:' + address.port + '/v1';
      try {
        vi.stubEnv('SSRF_ALLOW_IP_ADDRESS_LIST', '127.0.0.1');
        vi.stubEnv('OPENAI_PROXY_URL', local);
        await db.insert(aiProviders).values({
          id: 'openai',
          userId,
          enabled: true,
          keyVaults: await seal(credential, local),
        });
        const sendLocal = createAdmissionFixture(
          db,
          deployment,
          userId,
          agentId,
          'tpc_loop_wire',
          'msg_loop_wire_user',
          'msg_loop_wire_reply',
          { provider: 'openai', model: 'gpt-4o' },
        );
        const { request } = await createTurnFixture({
          db,
          deployment,
          send: async (options) => {
            const admitted = await sendLocal(options);
            await db
              .update(messages)
              .set({ metadata: { futureField: 'legacy-private-note' } })
              .where(eq(messages.id, 'msg_loop_wire_user'));
            await withLockedTurn(db, deployment, admitted.operationId, async (turn) => {
              const plan = await readPlan(turn);
              plan.tracePolicy = 'full';
              if (rejectSampling)
                plan.route!.optionsJson = JSON.stringify({
                  temperature: 0.4,
                  top_p: 0.9,
                  max_tokens: 64,
                });
              await storePlan(turn.db, admitted.operationId, turn.state.branchId!, plan);
            });
            return admitted;
          },
          store,
          userId,
        })();
        async function call(input: typeof request) {
          const stream = streamModel(db, store, input, new AbortController().signal);
          const frames = await Array.fromAsync(stream);
          const final = frames.at(-1)!;
          expect(final.errorMessage).toBe('');
          expect(final.complete).toBe(true);
          expect(frames.map((frame) => frame.textDelta).join('')).toBe('answer');
          expect(Number(final.evidence!.encodedBytes)).toBe(received.at(-1)?.length);
          const mapping = final.evidence!.mappingJson;
          for (const marker of ['futureField', 'legacy-private-note']) {
            expect(mapping.includes(marker) || received.at(-1)!.includes(marker)).toBe(false);
          }
          expect([local, credential, 'user input'].some((item) => mapping.includes(item))).toBe(
            false,
          );
          return { prefix: JSON.parse(mapping).prefix, cacheRead: final.usage?.cacheRead };
        }
        if (rejectSampling) {
          const rejected = await Array.fromAsync(
            streamModel(
              db,
              store,
              {
                ...request,
                attemptId: 'unsupported',
                requestKey: 'unsupported-key',
                planDigest: 'unsupported-digest',
              },
              new AbortController().signal,
            ),
          );
          expect(rejected.at(-1)?.evidence).toMatchObject({
            errorClass: 'unsupported_temperature',
            disposition: 'rejected',
          });
          expect(received).toHaveLength(1);
          expect(JSON.parse(received.pop()!.toString())).toMatchObject({
            temperature: 0.4,
            top_p: 0.9,
            max_tokens: 64,
          });
          if (!request.plan?.route) throw new Error('Missing fixture route');
          request.plan.route = clone(RouteSchema, request.plan.route);
          request.plan.route.optionsJson = JSON.stringify({ top_p: 0.9, max_tokens: 64 });
        }
        const first = await call(request);
        if (rejectSampling) {
          const exact = JSON.parse(received[0].toString());
          expect(exact).toMatchObject({ top_p: 0.9, max_tokens: 64 });
          expect(exact.temperature).toBeUndefined();
        }
        const second = await call({
          ...request,
          attemptId: 'model-2',
          requestKey: 'request2',
          iterationNo: 2,
          planDigest: 'digest2',
          messages: [
            ...request.messages,
            create(ModelMessageSchema, { role: 'assistant', content: 'answer' }),
          ],
        });
        expect(received).toHaveLength(2);
        const bound = rejectSampling ? 64 : undefined;
        expect(Number(request.plan!.route!.reservedOutput)).toBeGreaterThan(0);
        for (const body of received) expect(JSON.parse(body.toString()).max_tokens).toBe(bound);
        expect(first.prefix.baseline).toBe('cold');
        expect(first.cacheRead).toBeUndefined();
        expect(second.cacheRead).toBe(0n);
        let common = 0;
        while (common < received[0].length && received[0][common] === received[1][common]) common++;
        expect(second.prefix).toMatchObject({
          baseline: 'warm',
          previousDigest: request.planDigest,
          normalized: { firstChanged: 'messages[' + request.messages.length + ']' },
          wire: { status: 'measured', commonBytes: common, firstChanged: 'messages' },
        });
        releasePrefix(request);
      } finally {
        server.closeAllConnections();
        server.close();
      }
    },
  );

  it('keeps both revisions stable on reads and invalidates a same-name key or endpoint rotation, including A→B→A', async () => {
    const read = () => resolveRoute(db, { userId }, provider, model);
    const original = await read();
    expect(original.capabilities).toContain('signatures');
    expect((await read()).routeRef).toBe(original.routeRef);
    const [first] = await db
      .select({ value: aiProviders.keyVaults })
      .from(aiProviders)
      .where(eq(aiProviders.userId, userId));
    const routes = [original];
    for (const keyVaults of [
      await seal(synthetic()),
      await seal(credential, 'https://' + synthetic() + '.invalid'),
      first.value,
    ]) {
      await db.update(aiProviders).set({ keyVaults }).where(eq(aiProviders.userId, userId));
      routes.push(await read());
    }
    expect(new Set(routes.map((r) => r.routeRef)).size).toBe(routes.length);
    expect(new Set(routes.map((r) => r.authorizationRef)).size).toBe(routes.length);
    for (const route of routes) {
      const wire = Buffer.from(toBinary(RouteSchema, route));
      expect([credential, endpoint, first.value!].some((value) => wire.includes(value))).toBe(
        false,
      );
    }
  });

  it('cannot dispatch stale private input after changing the active channel between sync and send', async () => {
    const { acquired, request, turnId } = await fixture();
    const prior = acquired.plan!.route!;
    await db
      .update(aiProviders)
      .set({ keyVaults: await seal(synthetic()) })
      .where(eq(aiProviders.userId, userId));
    await expect(store.dispatch(request)).rejects.toBeInstanceOf(PlanChanged);
    const ledger = await modelRequests(db, turnId);
    expect(ledger).toHaveLength(0);
    const sync = await store.sync(
      create(SyncRequestSchema, {
        workerId: 'worker',
        turnId,
        epoch: acquired.epoch,
        historyRev: acquired.historyRev,
        versions: acquired.plan!.versions,
      }),
    );
    expect(sync.invalidateFrom).toBe('route');
    expect(sync.plan?.route?.routeRef).not.toBe(prior.routeRef);
    request.plan = sync.plan;
    request.messages.push(
      create(ModelMessageSchema, {
        role: 'assistant',
        provider,
        routeRef: prior.routeRef,
        content: 'visible answer',
        reasoning: 'private',
        signature: 'private-signature',
        toolCalls: [{ name: 'read', id: 'id', argumentsJson: '{}', signature: 'private-call' }],
      }),
    );
    const admitted = await store.dispatch(request);
    const rendered = await payloadFor(admitted, request);
    const item = rendered.messages.at(-1)!;
    expect(item.content).toBe('visible answer');
    expect(item.reasoning).toBeUndefined();
    expect(item.tool_calls?.[0].thoughtSignature).toBeUndefined();
  });

  it('never assumes a single upstream identity for a rotating key pool', async () => {
    await db
      .update(aiProviders)
      .set({ keyVaults: await seal(credential + ',' + synthetic()) })
      .where(eq(aiProviders.userId, userId));
    const route = await resolveRoute(db, { userId }, provider, model);
    expect(route.capabilities).toContain('tools');
    expect(route.capabilities).not.toContain('signatures');
    expect(route.capabilities).not.toContain('reasoning');
  });

  it('admits one last request without tools once the steps or the time run out', async () => {
    const { request, turnId } = await fixture();
    const { plan } = await readLaunch(db, turnId);
    const { maxRuns } = plan.budget!;
    const notice = create(ModelMessageSchema, {
      content: 'Write your final response',
      role: 'system',
    });
    const attempt = (n: number, change: Partial<typeof request>) =>
      store.dispatch({
        ...request,
        attemptId: `closing-${n}`,
        planDigest: `closing-${n}`,
        requestKey: `closing-${n}`,
        ...change,
      });
    const closing = {
      iterationNo: maxRuns + 1,
      messages: [...request.messages, notice],
      plan: { ...request.plan!, tools: [] },
    };
    const refused = { code: Code.InvalidArgument };
    await expect(attempt(1, { iterationNo: maxRuns + 1 })).rejects.toMatchObject(refused);
    await expect(attempt(2, { ...closing, messages: request.messages })).rejects.toMatchObject(
      refused,
    );
    await expect(attempt(3, { ...closing, iterationNo: maxRuns + 2 })).rejects.toMatchObject(
      refused,
    );
    plan.budget!.deadlineMs = BigInt(Date.now() - 1);
    await withLockedTurn(db, deployment, turnId, (turn) =>
      storePlan(turn.db, turnId, turn.state.branchId!, plan),
    );
    await expect(attempt(4, { iterationNo: 1 })).rejects.toMatchObject({
      code: Code.FailedPrecondition,
    });
    const admitted = await attempt(5, closing);
    const { messages, tools } = await payloadFor(admitted, { ...request, ...closing });
    expect(messages.at(-1)).toEqual({ content: notice.content, role: 'system' });
    expect(tools).toBeUndefined();
  });

  it('freezes one authorized reader across a concurrent provider edit', async () => {
    const { request } = await fixture();
    const admitted = await store.dispatch(request);
    await db
      .update(aiProviders)
      .set({ keyVaults: await seal(synthetic()), config: { enableResponseApi: true } })
      .where(eq(aiProviders.userId, userId));
    expect(await resolveProviderResponseApiMode(db, userId, provider)).toBe('responses');
    expect(
      await resolveProviderResponseApiMode(
        db,
        userId,
        provider,
        undefined,
        admitted.readProviderConfig,
      ),
    ).toBeUndefined();
    const fresh = await resolveRoute(db, { userId }, provider, model);
    expect(fresh.protocol).toBe('responses');
    expect(fresh.routeRef).not.toBe(admitted.plan?.route?.routeRef);
    expect(
      JSON.stringify(admitted, (_, v) => (typeof v === 'bigint' ? v.toString() : v)).includes(
        'keyVaults',
      ),
    ).toBe(false);
  });

  it('distinguishes account, server credential, proxy, protocol and model row revisions without exposing them', async () => {
    await db.delete(aiProviders).where(eq(aiProviders.userId, userId));
    const read = () => resolveRoute(db, { userId }, provider, model);
    vi.stubEnv('ANTHROPIC_API_KEY', credential);
    vi.stubEnv('ANTHROPIC_PROXY_URL', endpoint);
    const first = await read();
    expect(first.capabilities).toContain('signatures');
    const routes = [first];
    vi.stubEnv('ANTHROPIC_API_KEY', synthetic());
    routes.push(await read());
    vi.stubEnv('ANTHROPIC_PROXY_URL', 'https://' + synthetic() + '.invalid');
    routes.push(await read());
    await db
      .update(aiModels)
      .set({ contextWindowTokens: 65536 })
      .where(eq(aiModels.userId, userId));
    routes.push(await read());
    expect(routes.at(-1)?.contextWindow).toBe(65536n);
    expect(new Set(routes.map((r) => r.routeRef)).size).toBe(routes.length);
    const wire = Buffer.from(toBinary(RouteSchema, first));
    expect([credential, endpoint].some((value) => wire.includes(value))).toBe(false);
    const account = (id: string) =>
      resolveRoute(db, { userId: id, workspaceId: 'ws_loop' }, provider, model);
    expect((await account(userId)).routeRef).not.toBe(
      (await account('loop-channel-peer')).routeRef,
    );
  });
});

describe('authorized plan reads', () => {
  it('reuses a verified body, isolates mutable callers and validates changes within one transaction', async () => {
    const { turnId } = await fixture();
    await withLockedTurn(db, deployment, turnId, async (turn) => {
      const storage = records(turn.db, turnId);
      const cold = await storage.get<{ plan: string; digest: string }>('launch', 'plan');
      expect(cold?.data.plan).toBeTruthy();
      const initial = await readPlan(turn);
      expect(initial.route?.model).toBe(model);
      initial.route!.model = 'mutated';
      expect((await readLaunch(turn.db, turnId)).plan.route?.model).toBe(model);
      await expect(readLaunch(turn.db, 'different-scope')).rejects.toThrow();
      const damaged = await storage.write(
        'launch',
        'plan',
        { ...cold!.data, plan: 'damaged' },
        cold!.version,
      );
      await expect(readPlan(turn)).rejects.toThrow('Missing or invalid launch plan');
      const restored = await storage.write('launch', 'plan', cold!.data, damaged);
      expect((await readPlan(turn)).route!.model).toBe(model);
      await storage.remove('launch', 'plan', restored);
      await expect(readPlan(turn)).rejects.toThrow('Missing or invalid launch plan');
    });
  });
  it('counts retries separately from visible steps and ignores repeated final receipts', async () => {
    const { turnId, request, dispatch } = await fixture();
    await dispatch();
    const next = { ...request, attemptId: 'retry-1', requestKey: 'retry-key' };
    await dispatch(next);
    await finalizeAttempt(db, next, 'failed');
    await expect(dispatch({ ...request, attemptId: 'conflict' })).rejects.toThrow();
    await saveProgress(
      db,
      deployment,
      create(SaveProgressRequestSchema, {
        turnId,
        epoch: next.epoch,
        historyRev: 1n,
        run: {
          attemptId: next.attemptId,
          iterationNo: 1,
          requestKey: next.requestKey,
          model: next.model,
          provider: next.provider,
          response: { id: next.attemptId, role: 'assistant', content: 'after retry' },
        },
      }),
    );
    const [progress] = await db
      .select()
      .from(agentOperations)
      .where(eq(agentOperations.id, turnId));
    expect(progress).toMatchObject({
      llmCalls: 2,
      stepCount: 1,
      totalInputTokens: 4,
      totalOutputTokens: 6,
      totalTokens: 10,
    });
    expect(progress.updatedAt.getTime()).toBeGreaterThanOrEqual(progress.createdAt.getTime());
  });
  it('never moves an existing attempt backwards on a retry with a used request key', async () => {
    const { turnId, request, dispatch } = await fixture();
    await dispatch();
    await dispatch({ ...request, attemptId: 'new-attempt', requestKey: 'new-key', iterationNo: 2 });
    await expect(dispatch({ ...request, attemptId: 'another', iterationNo: 3 })).rejects.toThrow();
    const state = await withLockedTurn(db, deployment, turnId, async (turn) => turn.state);
    expect(state).toMatchObject({
      phase: 'dispatched',
      attemptId: 'new-attempt',
    });
    const persisted = await modelRequests(db, turnId);
    expect(persisted.map(({ attemptId }) => attemptId).sort()).toEqual([
      request.attemptId,
      'new-attempt',
    ]);
  });
});
