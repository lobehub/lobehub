// @vitest-environment node
/**
 * End-to-end over the REST surface: `POST /runs` starts a real agent run (the
 * same `AiAgentService` / runtime the app uses, with in-memory state and
 * stream managers and a stubbed LLM), then the run is followed and steered
 * only through `/runs/*`.
 */
import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import OpenAI from 'openai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getTestDB } from '@/database/core/getTestDB';
import { agentOperations, agents, files, messages, topics, users } from '@/database/schemas';
import { deployGo } from '@/server/modules/GoAgentRuntime/deployment.testHelper';
import { ToolExecutionService } from '@/server/services/toolExecution';

process.env.OPENAI_API_KEY = 'sk-test-fake-api-key-for-testing';
process.env.KEY_VAULTS_SECRET ??= Buffer.alloc(32, 7).toString('base64');

const db = await getTestDB();

vi.mock('@/database/core/db-adaptor', () => ({ getServerDB: async () => db }));
vi.mock('@/database/models/rbac', () => ({
  RbacModel: class {
    hasAnyPermission = async () => true;
  },
}));
vi.mock('../middleware/auth', () => ({
  requireAuth: async (_c: any, next: any) => next(),
}));
vi.mock('@/server/services/file', () => ({
  FileService: vi.fn().mockImplementation(function () {
    return {
      getFileAccessUrl: vi.fn(
        async ({ id }: { id: string }) => `https://files.example.com/f/${id}`,
      ),
      getFullFileUrl: vi.fn(async (path: string) => (path ? `/files${path}` : null)),
    };
  }),
}));

const { default: RunRoutes } = await import('./runs.route');
const { default: ResponsesRoutes } = await import('./responses.route');
const { default: ImRoutes } = await import('./im.route');
const { RunEventSchema, RunSchema } = await import('../types/run.type');

const USER = 'runs-integration-user';
const STRANGER = 'runs-integration-stranger';
const FINAL_ANSWER = 'It is sunny in Hangzhou, 15-22°C.';
const TIMEOUT = 30_000;

const request = (
  path: string,
  init: { as?: string; body?: unknown; headers?: Record<string, string>; method?: string } = {},
) => {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('userId' as never, (init.as ?? USER) as never);
    await next();
  });
  app.route('/', RunRoutes);
  return app.request(path, {
    headers: {
      ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...init.headers,
    },
    method: init.method ?? 'GET',
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
};

const json = async (res: Response) => ((await res.json()) as { data: any }).data;

/** Parse an SSE body into `{ event, id, data }` messages. */
const readEvents = async (res: Response) =>
  (await res.text())
    .split('\n\n')
    .filter((block) => block.trim() && !block.startsWith(':'))
    .map((block) => {
      const fields = Object.fromEntries(
        block.split('\n').map((line) => {
          const colon = line.indexOf(':');
          return [line.slice(0, colon), line.slice(colon + 1).trimStart()];
        }),
      );
      return { data: JSON.parse(fields.data), event: fields.event, id: fields.id };
    });

/** Poll `GET /runs/{id}` until the run leaves `queued` / `running`. */
const waitForStop = async (id: string) => {
  const deadline = Date.now() + TIMEOUT;
  while (Date.now() < deadline) {
    const run = await json(await request(`/${id}`));
    if (!['queued', 'running'].includes(run.status)) return run;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Run ${id} did not stop within ${TIMEOUT}ms`);
};

const responsesStream = (chunks: unknown[]) => {
  const iterator = () => ({
    [Symbol.asyncIterator]: async function* () {
      for (const chunk of chunks) yield chunk;
    },
    toReadableStream: () =>
      new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(chunk);
          controller.close();
        },
      }),
  });
  return Object.assign(iterator(), { tee: () => [iterator(), iterator()] });
};

const created = (id: string) => ({
  response: {
    created_at: 0,
    id,
    model: 'gpt-5-pro',
    object: 'response',
    output: [],
    status: 'in_progress',
  },
  type: 'response.created',
});

/** First model turn: say something, then call web search. */
const searchTurn = () => {
  const call = {
    arguments: JSON.stringify({ query: 'Hangzhou weather' }),
    call_id: 'call_search_1',
    name: 'lobe-web-browsing____search',
    type: 'function_call',
  };
  const text = 'Let me look that up.';
  return responsesStream([
    created('resp_1'),
    {
      item: { content: [], id: 'msg_1', role: 'assistant', status: 'in_progress', type: 'message' },
      output_index: 0,
      type: 'response.output_item.added',
    },
    {
      content_index: 0,
      delta: text,
      item_id: 'msg_1',
      output_index: 0,
      type: 'response.output_text.delta',
    },
    { item: call, output_index: 1, type: 'response.output_item.added' },
    {
      response: {
        created_at: 0,
        id: 'resp_1',
        model: 'gpt-5-pro',
        object: 'response',
        output: [
          {
            content: [{ text, type: 'output_text' }],
            id: 'msg_1',
            role: 'assistant',
            status: 'completed',
            type: 'message',
          },
          call,
        ],
        status: 'completed',
        usage: { input_tokens: 50, output_tokens: 20, total_tokens: 70 },
      },
      type: 'response.completed',
    },
  ]);
};

/** Second model turn: the answer. */
const answerTurn = () =>
  responsesStream([
    created('resp_2'),
    {
      content_index: 0,
      delta: FINAL_ANSWER,
      item_id: 'msg_2',
      output_index: 0,
      type: 'response.output_text.delta',
    },
    {
      response: {
        created_at: 0,
        id: 'resp_2',
        model: 'gpt-5-pro',
        object: 'response',
        output: [
          {
            content: [{ text: FINAL_ANSWER, type: 'output_text' }],
            id: 'msg_2',
            role: 'assistant',
            status: 'completed',
            type: 'message',
          },
        ],
        status: 'completed',
        usage: { input_tokens: 90, output_tokens: 15, total_tokens: 105 },
      },
      type: 'response.completed',
    },
  ]);

let agentId: string;
let executeTool: ReturnType<typeof vi.spyOn>;
let modelCall: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  await db.delete(users);
  await db.insert(users).values([{ id: USER }, { id: STRANGER }]);
  const [agent] = await db
    .insert(agents)
    .values({
      chatConfig: { searchMode: 'auto' },
      model: 'gpt-5-pro',
      plugins: [],
      provider: 'openai',
      systemRole: 'You answer weather questions.',
      title: 'Weather',
      userId: USER,
    })
    .returning();
  agentId = agent.id;

  let turn = 0;
  modelCall = vi
    .spyOn(OpenAI.Responses.prototype, 'create')
    .mockImplementation(
      () => Promise.resolve((++turn === 1 ? searchTurn() : answerTurn()) as any) as any,
    );
  executeTool = vi.spyOn(ToolExecutionService.prototype, 'executeTool').mockResolvedValue({
    content: 'Hangzhou: sunny, 15-22°C',
    error: null,
    executionTime: 5,
    state: {},
    success: true,
  } as any);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('run protocol negotiation', () => {
  beforeEach(deployGo);

  const preferGo = () =>
    db
      .update(agents)
      .set({ chatConfig: { newTopicHarness: 'go-v1' } })
      .where(eq(agents.id, agentId));
  const harnessOf = async (id: string) => {
    const [topic] = await db.select().from(topics).where(eq(topics.id, id));
    return topic.metadata?.harness;
  };

  it(
    'starts a fresh run of an Agent that prefers Go there, and keeps an older topic on its engine',
    async () => {
      const oldTopic = 'tpc_run_legacy';
      await db.insert(topics).values({ id: oldTopic, userId: USER, agentId });
      await preferGo();
      const result = await request('/', {
        body: { agentId, input: 'New conversation' },
        method: 'POST',
      });
      expect(result.status).toBe(202);
      const fresh = await json(result);
      expect(fresh.id).toMatch(/^op_\d{13}_.+_go_[\da-f]{32}$/);
      expect(await harnessOf(fresh.topicId)).toBe('go-v1');
      expect(modelCall).not.toHaveBeenCalled();
      const legacyResult = await request('/', {
        body: {
          agentId,
          topicId: oldTopic,
          input: 'Continue',
          approvalMode: 'allow-list',
          allowList: [],
        },
        method: 'POST',
      });
      expect(legacyResult.status).toBe(202);
      const run = await json(legacyResult);
      expect(run.topicId).toBe(oldTopic);
      expect(run.id).not.toMatch(/^op_\d{13}_.+_go_[\da-f]{32}$/);
      expect((await waitForStop(run.id)).status).toBe('waiting_for_human');
    },
    TIMEOUT,
  );

  it(
    'runs an Agent that prefers Go on the previous engine when the deployment has no Go',
    async () => {
      vi.unstubAllEnvs();
      await preferGo();
      const result = await request('/', {
        body: {
          agentId,
          input: 'New conversation',
          approvalMode: 'allow-list',
          allowList: [],
        },
        method: 'POST',
      });
      expect(result.status).toBe(202);
      const run = await json(result);
      expect(run.id).not.toMatch(/^op_\d{13}_.+_go_[\da-f]{32}$/);
      expect(await harnessOf(run.topicId)).toBeUndefined();
      expect((await waitForStop(run.id)).status).toBe('waiting_for_human');
    },
    TIMEOUT,
  );

  it('refuses an OpenResponses stream only in a conversation of the Go engine, and says why', async () => {
    const app = new Hono();
    app.use('*', async (c, next) => {
      c.set('userId' as never, USER as never);
      await next();
    });
    app.route('/', ResponsesRoutes);
    const topicId = 'tpc_run_bound';
    await db
      .insert(topics)
      .values({ agentId, id: topicId, userId: USER, metadata: { harness: 'go-v1' } });
    await preferGo();
    const stream = (previous?: string) =>
      app.request('/', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: agentId,
          input: 'OpenResponses',
          previous_response_id: previous,
          stream: true,
        }),
      });
    const refused = await stream(topicId);
    expect(refused.status).toBe(412);
    expect(refused.headers.get('content-type')).not.toContain('event-stream');
    const text = await refused.text();
    expect(text).toContain('This API cannot continue a conversation');
    // There is no app to update.
    expect(text).not.toContain('update the app');
    expect(modelCall).not.toHaveBeenCalled();

    // A new one begins on the previous engine, as it does without a stream.
    const opened = await stream();
    expect(opened.status).toBe(200);
    expect(opened.headers.get('content-type')).toContain('event-stream');
    await opened.text();
    const all = await db.select().from(topics).where(eq(topics.userId, USER));
    const fresh = all.find(({ id }) => id !== topicId);
    expect(fresh).toBeDefined();
    expect(fresh?.metadata?.harness).toBeUndefined();
  });

  it('tells of a run of the Go engine that has ended, also when that engine is gone', async () => {
    const topicId = 'tpc_bound_operation';
    const id = 'op_1798459200000_agt_a_tpc_b_go_860b5642e5a04b7e9c117516831b81d3';
    await db.delete(agentOperations).where(eq(agentOperations.id, id));
    await db
      .insert(topics)
      .values({ agentId, id: topicId, userId: USER, metadata: { harness: 'go-v1' } });
    await db.insert(agentOperations).values({
      id,
      agentId,
      topicId,
      userId: USER,
      status: 'interrupted',
    });
    vi.unstubAllEnvs();
    expect(await json(await request('/' + id))).toMatchObject({ id, status: 'cancelled' });
    expect(await json(await request('/' + id + '/interventions'))).toEqual({ items: [] });
    // Not refused: it reaches the queue, which this suite has no Redis for.
    expect((await request('/' + id + '/messages')).status).toBe(503);
    const events = await readEvents(await request('/' + id + '/events'));
    expect(events.map(({ event }) => event)).toEqual(['run.started', 'run.cancelled']);
    const late = await request('/' + id + '/tool-results', {
      body: { results: [{ callId: 'call_1', output: 'Late' }] },
      method: 'POST',
    });
    expect(late.status).toBe(409);
    expect(await late.text()).toContain('not waiting for results of your tools');
    const context = await request('/' + id + '/context', { body: { contexts: [] }, method: 'PUT' });
    expect(context.status).toBe(409);
    for (const path of ['', '/events', '/interventions'])
      expect((await request('/' + id + path, { as: STRANGER })).status).toBe(404);
    expect(modelCall).not.toHaveBeenCalled();
  });
});

/** Start a run whose every tool call asks for approval, and wait for it to park. */
const startParkedRun = async () => {
  const res = await request('/', {
    body: {
      agentId,
      allowList: [],
      approvalMode: 'allow-list',
      input: 'How is the weather in Hangzhou?',
    },
    method: 'POST',
  });
  expect(res.status).toBe(202);
  const { id, status, topicId } = await json(res);
  expect(status).toBe('queued');
  expect(topicId).toBeTruthy();

  const parked = await waitForStop(id);
  expect(parked.status).toBe('waiting_for_human');
  return { id, parked };
};

describe('runs: start → events → approval → completion', () => {
  it(
    'follows the run through its event stream, approves the tool call and completes',
    async () => {
      const { id, parked } = await startParkedRun();

      expect(() => RunSchema.parse(parked)).not.toThrow();
      expect(parked.pendingInterventionCount).toBe(1);
      expect(executeTool).not.toHaveBeenCalled();

      // The run's stream replays what happened and closes on the park.
      const events = await readEvents(await request(`/${id}/events`));
      for (const { data } of events) expect(() => RunEventSchema.parse(data)).not.toThrow();
      const types = events.map(({ event }) => event);
      expect(types[0]).toBe('run.started');
      expect(types).toContain('message.delta');
      expect(types).toContain('message.completed');
      expect(types.slice(-2)).toEqual(['intervention.requested', 'run.waiting']);
      expect(events[0].id).toMatch(/^\d+-\d+$/);
      const requested = events.at(-2)!.data.data.interventions;
      expect(requested).toEqual([
        expect.objectContaining({
          id: 'call_search_1',
          tool: expect.objectContaining({ apiName: 'search', identifier: 'lobe-web-browsing' }),
          type: 'approval',
        }),
      ]);

      // Resuming after the first event skips it.
      const resumed = await readEvents(
        await request(`/${id}/events`, { headers: { 'Last-Event-ID': events[0].id } }),
      );
      expect(resumed[0].event).not.toBe('run.started');
      expect(resumed.at(-1)!.event).toBe('run.waiting');

      const { items } = await json(await request(`/${id}/interventions`));
      expect(items.map((item: any) => item.id)).toEqual(['call_search_1']);

      // An answer does not fit an approval.
      const misfit = await request(`/${id}/interventions/call_search_1`, {
        body: { action: 'answer', content: 'yes' },
        method: 'POST',
      });
      expect(misfit.status).toBe(400);

      const approved = await request(`/${id}/interventions/call_search_1`, {
        body: { action: 'approve' },
        method: 'POST',
      });
      expect(approved.status).toBe(200);
      const { continuedByRunId } = await json(approved);
      expect(continuedByRunId).toBeTruthy();
      expect(continuedByRunId).not.toBe(id);

      const finished = await waitForStop(continuedByRunId);
      expect(finished.status).toBe('completed');
      expect(finished.result.content).toBe(FINAL_ANSWER);
      expect(executeTool).toHaveBeenCalledWith(
        expect.objectContaining({ apiName: 'search', identifier: 'lobe-web-browsing' }),
        expect.anything(),
      );

      expect((await json(await request(`/${id}`))).continuedByRunId).toBe(continuedByRunId);

      const tail = await readEvents(await request(`/${continuedByRunId}/events`));
      const tailTypes = tail.map(({ event }) => event);
      expect(tailTypes).toContain('tool_call.completed');
      expect(tailTypes.at(-1)).toBe('run.completed');
      expect(tail.at(-1)!.data.data.result.content).toBe(FINAL_ANSWER);

      // The intervention is gone once resolved.
      const again = await request(`/${id}/interventions/call_search_1`, {
        body: { action: 'approve' },
        method: 'POST',
      });
      expect(again.status).toBe(404);
    },
    TIMEOUT * 2,
  );
});

/** Poll `GET /runs/{id}` until `done` holds for the run, then stop on its next settle. */
const waitUntil = async (id: string, done: (run: any) => boolean) => {
  const deadline = Date.now() + TIMEOUT;
  while (Date.now() < deadline) {
    const run = await json(await request(`/${id}`));
    if (done(run)) return waitForStop(id);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Run ${id} did not change within ${TIMEOUT}ms`);
};

/** First model turn of a client-tool run: call the caller's `take_screenshot`. */
const screenshotTurn = () => {
  const call = {
    arguments: '{}',
    call_id: 'call_shot_1',
    name: 'lobe-client-fn____take_screenshot',
    type: 'function_call',
  };
  return responsesStream([
    created('resp_shot'),
    { item: call, output_index: 0, type: 'response.output_item.added' },
    {
      response: {
        created_at: 0,
        id: 'resp_shot',
        model: 'gpt-5-mini',
        object: 'response',
        output: [{ ...call, id: 'fc_1', status: 'completed' }],
        status: 'completed',
        usage: { input_tokens: 50, output_tokens: 5, total_tokens: 55 },
      },
      type: 'response.completed',
    },
  ]);
};

describe('runs: client tool results with images, on an overridden model', () => {
  it(
    'shows the images attached to a tool result to the next model call',
    async () => {
      // The assertion reads the image URL in the model request; with base64 images on (as in a
      // local .env) the runtime would instead try to download the placeholder URL.
      vi.stubEnv('LLM_VISION_IMAGE_USE_BASE64', '0');
      let turn = 0;
      modelCall.mockImplementation(
        () => Promise.resolve((++turn === 1 ? screenshotTurn() : answerTurn()) as any) as any,
      );
      const [image] = await db
        .insert(files)
        .values({
          fileType: 'image/png',
          name: 'view.png',
          size: 10,
          url: 'files/view.png',
          userId: USER,
        })
        .returning();

      const started = await request('/', {
        body: {
          agentId,
          input: 'Look at the model.',
          model: 'gpt-5-mini',
          provider: 'openai',
          tools: [{ name: 'take_screenshot', type: 'function' }],
        },
        method: 'POST',
      });
      expect(started.status).toBe(202);
      const { id } = await json(started);

      const parked = await waitForStop(id);
      expect(parked.status).toBe('waiting_for_tool_results');
      expect(parked.pendingToolCalls.map((call: any) => call.id)).toEqual(['call_shot_1']);

      const submitted = await request(`/${id}/tool-results`, {
        body: { results: [{ callId: 'call_shot_1', fileIds: [image.id], output: 'captured' }] },
        method: 'POST',
      });
      expect(submitted.status).toBe(200);

      const finished = await waitUntil(id, (run) => run.status !== 'waiting_for_tool_results');
      expect(finished.status).toBe('completed');
      expect(modelCall).toHaveBeenCalledTimes(2);
      for (const [body] of modelCall.mock.calls) expect((body as any).model).toBe('gpt-5-mini');
      expect(JSON.stringify((modelCall.mock.calls[1][0] as any).input)).toContain(
        `https://files.example.com/f/${image.id}`,
      );
    },
    TIMEOUT * 2,
  );

  it(
    'gives the calls back to the caller for an agent that starts conversations on the Go engine',
    async () => {
      deployGo();
      modelCall.mockImplementation(() => Promise.resolve(screenshotTurn() as any) as any);
      await db
        .update(agents)
        .set({ chatConfig: { newTopicHarness: 'go-v1' } })
        .where(eq(agents.id, agentId));
      const start = (topicId?: string) =>
        request('/', {
          body: {
            agentId,
            input: 'Look.',
            tools: [{ name: 'take_screenshot', type: 'function' }],
            topicId,
          },
          method: 'POST',
        });

      const started = await start();
      expect(started.status).toBe(202);
      const { id, topicId } = await json(started);
      expect((await waitForStop(id)).status).toBe('waiting_for_tool_results');
      // The conversation stays with the engine that began it.
      const [topic] = await db.select().from(topics).where(eq(topics.id, topicId));
      expect(topic.metadata?.harness).toBeUndefined();

      await db
        .insert(topics)
        .values({ agentId, id: 'tpc_bound_tools', metadata: { harness: 'go-v1' }, userId: USER });
      await db
        .insert(messages)
        .values({ content: 'Before.', role: 'user', topicId: 'tpc_bound_tools', userId: USER });
      expect((await start('tpc_bound_tools')).status).toBe(412);
    },
    TIMEOUT,
  );

  it(
    'refuses a tool result image the caller cannot see, without resuming the run',
    async () => {
      modelCall.mockImplementation(() => Promise.resolve(screenshotTurn() as any) as any);
      const [foreign] = await db
        .insert(files)
        .values({
          fileType: 'image/png',
          name: 'x.png',
          size: 10,
          url: 'files/x.png',
          userId: STRANGER,
        })
        .returning();

      const { id } = await json(
        await request('/', {
          body: { agentId, input: 'Look.', tools: [{ name: 'take_screenshot', type: 'function' }] },
          method: 'POST',
        }),
      );
      expect((await waitForStop(id)).status).toBe('waiting_for_tool_results');

      const submitted = await request(`/${id}/tool-results`, {
        body: { results: [{ callId: 'call_shot_1', fileIds: [foreign.id], output: 'captured' }] },
        method: 'POST',
      });
      expect(submitted.status).toBe(403);
      expect((await json(await request(`/${id}`))).status).toBe('waiting_for_tool_results');
    },
    TIMEOUT * 2,
  );
});

describe('runs: cancel', () => {
  it(
    'cancels a parked run without running the tool',
    async () => {
      const { id } = await startParkedRun();

      const res = await request(`/${id}/cancel`, { method: 'POST' });
      expect(res.status).toBe(200);
      expect(await json(res)).toEqual({ cancelled: true, id, status: 'cancelled' });

      const run = await json(await request(`/${id}`));
      expect(run.status).toBe('cancelled');
      expect(run.pendingInterventionCount).toBe(0);
      expect(executeTool).not.toHaveBeenCalled();

      const events = await readEvents(await request(`/${id}/events`));
      expect(events.at(-1)!.event).toBe('run.cancelled');

      // Cancelling again is a no-op.
      expect(await json(await request(`/${id}/cancel`, { method: 'POST' }))).toEqual({
        cancelled: false,
        id,
        status: 'cancelled',
      });
    },
    TIMEOUT * 2,
  );

  it(
    'cancels a run parked on client tools, answers its calls and frees the topic',
    async () => {
      let turn = 0;
      modelCall.mockImplementation(
        () => Promise.resolve((++turn === 1 ? screenshotTurn() : answerTurn()) as any) as any,
      );
      const started = await request('/', {
        body: {
          agentId,
          input: 'Look at the model.',
          tools: [{ name: 'take_screenshot', type: 'function' }],
        },
        method: 'POST',
      });
      const { id, topicId } = await json(started);
      expect((await waitForStop(id)).status).toBe('waiting_for_tool_results');

      expect(await json(await request(`/${id}/cancel`, { method: 'POST' }))).toEqual({
        cancelled: true,
        id,
        status: 'cancelled',
      });
      expect((await json(await request(`/${id}`))).status).toBe('cancelled');
      expect((await readEvents(await request(`/${id}/events`))).at(-1)!.event).toBe(
        'run.cancelled',
      );

      const next = await request('/', {
        body: { agentId, input: 'Carry on.', topicId },
        method: 'POST',
      });
      expect(next.status).toBe(202);
      const { id: nextId } = await json(next);
      expect((await waitForStop(nextId)).status).toBe('completed');

      const resumedInput = JSON.stringify((modelCall.mock.calls[1][0] as any).input);
      expect(resumedInput).toContain('function_call_output');
      expect(resumedInput).toContain('call_shot_1');
      expect(resumedInput).toContain('Tool execution was aborted by user.');
    },
    TIMEOUT * 2,
  );
});

describe('runs: ownership', () => {
  it(
    'hides a run from another user, on every sub-resource',
    async () => {
      const { id } = await startParkedRun();

      for (const [path, method] of [
        [`/${id}`, 'GET'],
        [`/${id}/events`, 'GET'],
        [`/${id}/interventions`, 'GET'],
        [`/${id}/cancel`, 'POST'],
      ] as const) {
        const res = await request(path, { as: STRANGER, method });
        expect(res.status, `${method} ${path}`).toBe(404);
      }
      const resolve = await request(`/${id}/interventions/call_search_1`, {
        as: STRANGER,
        body: { action: 'approve' },
        method: 'POST',
      });
      expect(resolve.status).toBe(404);
      expect((await json(await request(`/${id}`))).status).toBe('waiting_for_human');
    },
    TIMEOUT * 2,
  );
});

describe('runs: ids from other endpoints', () => {
  it(
    'reads the operationId returned by POST /im/messages as a run',
    async () => {
      const app = new Hono();
      app.use('*', async (c, next) => {
        c.set('userId' as never, USER as never);
        await next();
      });
      app.route('/im', ImRoutes);
      app.route('/runs', RunRoutes);

      const sent = await app.request('/im/messages', {
        body: JSON.stringify({ agentId, content: 'How is the weather in Hangzhou?' }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      });
      expect(sent.status).toBe(200);
      const { operationId, topicId } = await json(sent);
      expect(operationId).toBeTruthy();

      const res = await app.request(`/runs/${operationId}`);
      expect(res.status).toBe(200);
      const run = await json(res);
      expect(run).toMatchObject({ agentId, id: operationId, topicId });
      expect(() => RunSchema.parse(run)).not.toThrow();
    },
    TIMEOUT,
  );
});

describe('runs: runtimePrompt none', () => {
  it(
    'sends every model call only the agent system role, the conversation and the caller tools',
    async () => {
      let turn = 0;
      modelCall.mockImplementation(
        () => Promise.resolve((++turn === 1 ? screenshotTurn() : answerTurn()) as any) as any,
      );

      const started = await request('/', {
        body: {
          agentId,
          contexts: [{ content: 'bodies: 0', name: 'cad_state' }],
          input: 'Look at the model.',
          runtimePrompt: 'none',
          tools: [{ name: 'take_screenshot', type: 'function' }],
        },
        method: 'POST',
      });
      expect(started.status).toBe(202);
      const { id } = await json(started);

      expect((await waitForStop(id)).status).toBe('waiting_for_tool_results');
      const submitted = await request(`/${id}/tool-results`, {
        body: { results: [{ callId: 'call_shot_1', output: 'captured' }] },
        method: 'POST',
      });
      expect(submitted.status).toBe(200);

      const finished = await waitUntil(id, (run) => run.status !== 'waiting_for_tool_results');
      expect(finished.status).toBe('completed');
      expect(modelCall).toHaveBeenCalledTimes(2);
      for (const [body] of modelCall.mock.calls as any[]) {
        expect(body.tools.map((tool: any) => tool.name)).toEqual([
          'lobe-client-fn____take_screenshot',
        ]);
        expect(body.input[0]).toMatchObject({
          content: 'You answer weather questions.',
          role: 'developer',
        });
        expect(JSON.stringify(body.input)).not.toContain('runtime_context');
      }
      expect(JSON.stringify((modelCall.mock.calls[1][0] as any).input)).toContain('bodies: 0');
    },
    TIMEOUT * 2,
  );
});

describe('runs: reasoningEffort', () => {
  it(
    'runs every model call of the run at that effort, after a tool result too',
    async () => {
      let turn = 0;
      modelCall.mockImplementation(
        () => Promise.resolve((++turn === 1 ? screenshotTurn() : answerTurn()) as any) as any,
      );

      const started = await request('/', {
        body: {
          agentId,
          input: 'Look at the model.',
          model: 'gpt-5-mini',
          provider: 'openai',
          reasoningEffort: 'low',
          tools: [{ name: 'take_screenshot', type: 'function' }],
        },
        method: 'POST',
      });
      expect(started.status).toBe(202);
      const { id } = await json(started);

      expect((await waitForStop(id)).status).toBe('waiting_for_tool_results');
      const submitted = await request(`/${id}/tool-results`, {
        body: { results: [{ callId: 'call_shot_1', output: 'captured' }] },
        method: 'POST',
      });
      expect(submitted.status).toBe(200);

      const finished = await waitUntil(id, (run) => run.status !== 'waiting_for_tool_results');
      expect(finished.status).toBe('completed');
      expect(modelCall).toHaveBeenCalledTimes(2);
      for (const [body] of modelCall.mock.calls as any[]) {
        expect(body.reasoning?.effort).toBe('low');
      }
    },
    TIMEOUT * 2,
  );

  it('refuses a level the run model does not offer, before anything runs', async () => {
    const res = await request('/', {
      body: {
        agentId,
        input: 'Look at the model.',
        model: 'gpt-5-mini',
        provider: 'openai',
        reasoningEffort: 'max',
      },
      method: 'POST',
    });

    expect(res.status).toBe(400);
    const body = (await res.json()) as any;
    expect(body.code).toBe('validation_error');
    expect(JSON.stringify(body)).toContain('minimal, low, medium, high');
    expect(modelCall).not.toHaveBeenCalled();
  });

  it(
    'checks the level against the agent model when the run names none',
    async () => {
      await db.update(agents).set({ model: 'gpt-5-mini' }).where(eq(agents.id, agentId));

      const refused = await request('/', {
        body: { agentId, input: 'Look.', reasoningEffort: 'max' },
        method: 'POST',
      });
      expect(refused.status).toBe(400);

      const accepted = await request('/', {
        body: { agentId, input: 'Look.', reasoningEffort: 'minimal' },
        method: 'POST',
      });
      expect(accepted.status).toBe(202);
      await waitForStop((await json(accepted)).id);
    },
    TIMEOUT,
  );
});

describe('runs: toolChoice', () => {
  const runWith = async (toolChoice: unknown) => {
    let turn = 0;
    modelCall.mockImplementation(
      () => Promise.resolve((++turn === 1 ? screenshotTurn() : answerTurn()) as any) as any,
    );
    const started = await request('/', {
      body: {
        agentId,
        input: 'Look at the model.',
        toolChoice,
        tools: [{ name: 'take_screenshot', type: 'function' }],
      },
      method: 'POST',
    });
    expect(started.status).toBe(202);
    const { id } = await json(started);
    expect((await waitForStop(id)).status).toBe('waiting_for_tool_results');
    const submitted = await request(`/${id}/tool-results`, {
      body: { results: [{ callId: 'call_shot_1', output: 'captured' }] },
      method: 'POST',
    });
    expect(submitted.status).toBe(200);
    await waitUntil(id, (run) => run.status !== 'waiting_for_tool_results');
    expect(modelCall).toHaveBeenCalledTimes(2);
    return (modelCall.mock.calls as any[]).map(([body]) => body.tool_choice);
  };

  it(
    'sends a named function tool choice on every model call, under the name the model sees',
    async () => {
      expect(await runWith({ name: 'take_screenshot', type: 'function' })).toEqual([
        { name: 'lobe-client-fn____take_screenshot', type: 'function' },
        { name: 'lobe-client-fn____take_screenshot', type: 'function' },
      ]);
    },
    TIMEOUT * 2,
  );

  it(
    'sends required on every model call',
    async () => {
      expect(await runWith('required')).toEqual(['required', 'required']);
    },
    TIMEOUT * 2,
  );
});

describe('runs: usage', () => {
  it(
    'reports the input tokens the provider read from its prompt cache',
    async () => {
      const cachedAnswer = () =>
        responsesStream([
          created('resp_cached'),
          {
            content_index: 0,
            delta: FINAL_ANSWER,
            item_id: 'msg_cached',
            output_index: 0,
            type: 'response.output_text.delta',
          },
          {
            response: {
              created_at: 0,
              id: 'resp_cached',
              model: 'gpt-5-pro',
              object: 'response',
              output: [
                {
                  content: [{ text: FINAL_ANSWER, type: 'output_text' }],
                  id: 'msg_cached',
                  role: 'assistant',
                  status: 'completed',
                  type: 'message',
                },
              ],
              status: 'completed',
              usage: {
                input_tokens: 90,
                input_tokens_details: { cached_tokens: 64 },
                output_tokens: 15,
                total_tokens: 105,
              },
            },
            type: 'response.completed',
          },
        ]);
      modelCall.mockImplementation(() => Promise.resolve(cachedAnswer() as any) as any);

      const started = await request('/', { body: { agentId, input: 'hi' }, method: 'POST' });
      const { id } = await json(started);
      const run = await waitForStop(id);

      expect(run.status).toBe('completed');
      expect(run.usage).toMatchObject({ cachedInputTokens: 64, inputTokens: 90 });
    },
    TIMEOUT,
  );
});
