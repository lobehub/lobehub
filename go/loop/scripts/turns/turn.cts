/** Runs one turn of a conversation and writes down what cmd/replay-turn needs to run it again. */
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const w = require('./world.cts');
const { respond } = require('./wire.cts');

type Any = any;
const root = path.resolve(__dirname, '../../../..');
const { USER, clock, json, schema } = w;
const AGENT = 'agt_1';
/** Answers as a member of the group. */
const MEMBER = 'agt_2';
const GROUP = 'cg_1';
const revision = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const { loadModels } = w.load('packages/business/model-bank/src/model-config.ts');
const cards = w.load('packages/model-bank/src/aiModels/index.ts');
const { readFrozenModelFacts } = w.load('packages/mecha/src/index.ts');
const { createServerModelParamsProviders } = w.load('apps/server/src/modules/Mecha/ModelParams/providers.ts');
const { resolveModelMediaCapabilities } = w.load('apps/server/src/modules/AgentRuntime/resolveModelMediaCapabilities.ts');
const { ServerCompressionTransport } = w.load('apps/server/src/modules/AgentRuntime/adapters/ServerCompressionTransport.ts');
const { buildApprovalResumeContext, claimApprovalResume } = w.load('apps/server/src/services/aiAgent/pipeline/approvalResume.ts');
const { redisService } = w.load('apps/server/src/services/redis/index.ts');
const { buildGroupAgentContext } = w.load('apps/server/src/services/aiAgent/helpers/groupContext.ts');
const { contextReplayMessageIds } = w.load('packages/context-engine/src/utils/contextReplayMessages.ts');
const { parse } = w.load('packages/conversation-flow/src/index.ts');
const { and, eq, inArray } = require(require.resolve('drizzle-orm', { paths: [`${root}/packages/database`] }));

/** Switches of the provider clients. A turn names those that are set. */
const switches = ['ANTHROPIC_BETA_HEADERS', 'ANTHROPIC_ENABLE_INLINE_TOOLS', 'ANTHROPIC_MAX_USES', 'DEEPSEEK_TOOL_ANCHORING', 'LLM_VISION_IMAGE_USE_BASE64', 'OPENAI_RESPONSES_TOOL_ANCHORING', 'OPENAI_SEARCH_CONTEXT_SIZE', 'OPENAI_SERVICE_TIER_FLEX'];

const routes: Record<string, { apiType: string; options: Any }> = {
  anthropic: { apiType: 'anthropic', options: { baseURL: 'https://model.test' } },
  deepseek: { apiType: 'deepseek', options: { baseURL: 'https://model.test/v1' } },
  google: { apiType: 'google', options: { baseURL: 'https://model.test' } },
  openai: { apiType: 'openai', options: { baseURL: 'https://model.test/v1' } },
};

const cardOf = async (model: string, provider: string) => {
  const card = (await loadModels()).find((one: Any) => one.id === model && one.providerId === provider);
  if (!card) throw new Error(`${provider} has no model ${model}`);
  return card;
};
/** Makes the window of a model small, until the function it returns is called. */
const setWindow = async (model: string, provider: string, size?: number) => {
  const card = cards[provider].find((one: Any) => one.id === model);
  const own = card.contextWindowTokens;
  if (size) card.contextWindowTokens = size;
  if ((await cardOf(model, provider)).contextWindowTokens !== card.contextWindowTokens) throw new Error('the window did not change');
  return () => {
    card.contextWindowTokens = own;
  };
};
const routeFor = async ({ model, provider }: Any) => {
  const card = await cardOf(model, provider);
  return {
    apiType: routes[provider].apiType, cardJson: json({ contextWindowTokens: card.contextWindowTokens, pricing: card.pricing }),
    model, optionsJson: routes[provider].options, provider, revision: 'r1',
  };
};

// --- what is seen while a turn runs ------------------------------------------
interface Seen {
  before: Any[];
  /** The latest context that was built, and what it was built from. */
  built?: Any;
  first?: Any;
  iterations: Any[];
  /** Results in the order in which the calls ended. */
  results: { answer: string; call: string; result: Any }[];
  requests: Any[];
  spec: Any;
  stop?: () => Promise<void>;
}
let seen: Seen;

const build = w.ServerContextBuilder.prototype.build;
w.ServerContextBuilder.prototype.build = async function (input: Any) {
  const at = Date.now();
  const outer = this.ctx.tracingContextEngine;
  let engine: Any;
  this.ctx.tracingContextEngine = (...args: Any[]) => {
    engine = args[0];
    return outer?.(...args);
  };
  try {
    const output = await build.call(this, input);
    seen.built = { at, step: this.ctx.stepIndex };
    seen.first ??= { engine, state: input.state, tooling: w.resolveServerCallLlmTooling(this.ctx, input.state) };
    return output;
  } finally {
    this.ctx.tracingContextEngine = outer;
  }
};

const failureOf = (error: Any) => ({
  ...json(error && typeof error === 'object' ? { ...error } : {}), ...(error?.name && { name: error.name }), ...(error?.message && { message: error.message }),
});
const answerOf = (o: Any) =>
  json({
    answerFromThinking: o.answerSalvagedFromReasoning || undefined, cacheTtlSeconds: o.promptCache?.ttlSeconds, content: o.content ?? '',
    contentParts: o.hasContentImages ? o.contentParts : undefined, finishReason: o.finishReason ?? null, grounding: o.grounding ?? undefined,
    reasoning: o.reasoning ?? null, reasoningParts: o.hasReasoningImages ? o.reasoningParts : undefined, speed: o.speed,
    thinking: o.thinkingContent || undefined, toolCalls: o.toolCalls ?? [], usage: o.usage ?? null,
  });
/** Opens an iteration, or goes on with the one a retry belongs to. */
const iterationOf = (own: Any, same: (last: Any) => boolean) => {
  const last = seen.iterations.at(-1);
  if (last && same(last) && seen.before.length === 0) return last;
  const next = { ...own, ...(seen.before.length > 0 && { before: seen.before }), calls: [] };
  seen.before = [];
  seen.iterations.push(next);
  return next;
};

const LLM = w.ServerLLMTransport.prototype;
let asking: { kind: string; step: number } = { kind: 'turn', step: 0 };
const runAttempt = LLM.runAttempt;
LLM.runAttempt = async function (input: Any) {
  const step = this.ctx.stepIndex;
  const kind = input.state.forceFinish ? 'closing' : 'turn';
  const iteration = iterationOf(
    { assistantMessageId: input.assistantMessageId, at: seen.built.at, kind, step },
    (last) => last.assistantMessageId === input.assistantMessageId && last.kind !== 'summary',
  );
  asking = { kind, step };
  this.retryPolicy.waitForRetry = async (ms: number) => {
    clock.now += ms;
  };
  const execution = await runAttempt.call(this, input);
  const answer = answerOf(execution.output);
  const partial = answer.content || answer.toolCalls.length > 0 || answer.reasoning || answer.thinking;
  iteration.calls.push(execution.ok ? { answer } : { ...(partial && { answer }), error: failureOf(execution.error) });
  return execution;
};
for (const name of ['stream', 'streamWithContext']) {
  const own = LLM[name];
  LLM[name] = async function (...args: Any[]) {
    const step = this.ctx.stepIndex;
    const iteration = iterationOf({ at: seen.built?.step === step ? seen.built.at : Date.now(), kind: 'summary', step }, (last) => last.kind === 'summary' && last.step === step);
    asking = { kind: 'summary', step };
    try {
      const { content, usage } = await own.apply(this, args);
      iteration.calls.push({ answer: json({ content, finishReason: null, reasoning: null, toolCalls: [], usage: usage ?? null }) });
      return { content, usage };
    } catch (error) {
      iteration.calls.push({ error: failureOf(error) });
      throw error;
    }
  };
}
LLM.createModelRuntime = async function (provider: string) {
  const { apiType, options } = routes[provider];
  const runtime = new w.ModelRuntime(new w.runtimes[apiType]({ apiKey: 'offline', id: provider, ...options }));
  const chat = runtime.chat.bind(runtime);
  runtime.chat = async (payload: Any, more: Any) => {
    const { messages, tools, ...rest } = json(payload);
    const request: Any = { ...asking, messages, params: rest, tools: tools ?? [] };
    seen.requests.push(request);
    const n = seen.requests.length;
    w.network.answer = (url: string) => {
      // A recording knows when a request was built, not how long a failed one took.
      const reply = (request.reply ??= seen.spec.reply({ ...asking, names: request.tools.map((tool: Any) => tool.function.name), n }));
      if (!reply.refuse && !reply.cut) clock.now += 1500;
      return respond(url, reply, `${seen.spec.id}_${n}`, payload.model);
    };
    const from = w.network.bodies.length;
    try {
      return await chat(payload, more);
    } finally {
      // A client that repeats a refused request sends the same bytes again.
      Object.assign(request, w.network.bodies[from]);
    }
  };
  return runtime;
};
LLM.loadResponseApiMode = async () => seen.spec.apiMode;
ServerCompressionTransport.prototype.resolveModel = async () => seen.spec.summarizer;

w.ToolExecutionService.prototype.executeTool = async (call: Any) => {
  clock.now += 20;
  const result = await seen.spec.tool(call);
  if (seen.spec.stopAt?.(call)) {
    // The other calls of the step end first. Whether one of them has begun when
    // the user stops would be left to chance.
    await new Promise((resolve) => setTimeout(resolve, 100));
    seen.before.push({ stop: {} });
    await seen.stop!();
  }
  return result;
};
const run = w.ServerToolTransport.prototype.run;
w.ServerToolTransport.prototype.run = async function (call: Any, context: Any) {
  const execution = await run.call(this, call, context);
  seen.results.push({ answer: context.parentMessageId, call: call.id, result: json(execution.result) });
  return execution;
};

// --- the input of the turn -----------------------------------------------------
const isEqual = (a: Any, b: Any) => JSON.stringify(a) === JSON.stringify(b);
/** Like materials.ts of the service that starts turns in Go. */
const contextInput = (input: Any, messages: Any[], plain: Any) => {
  const {
    additionalVariables, attachmentPreviewFileIds, capabilities, contextReplay, enableAgentMode, forceFinish, historyCount, messages: _, model,
    modelDisplayName, modelKnowledgeCutoff, planTodo, provider, toolDiscoveryConfig, toolsConfig, ...facts
  } = input;
  const { injectTodos, ...plan } = planTodo ?? {};
  const own = new Map((plain?.availableTools ?? []).map((tool: Any) => [tool.identifier, tool]));
  const notes = (toolDiscoveryConfig?.availableTools ?? []).flatMap((tool: Any) => {
    const added = Object.entries(tool).filter(([name, value]) => !isEqual((own.get(tool.identifier) as Any)?.[name], value));
    return added.length > 0 ? [[tool.identifier, Object.fromEntries(added)]] : [];
  });
  return {
    ...facts,
    additionalVariables: additionalVariables && Object.fromEntries(Object.entries(additionalVariables).map(([name, value]) => [name, typeof value === 'function' ? value() : value])),
    contextReplay: contextReplay && {
      actorId: contextReplay.actorId, executionBinding: contextReplay.executionBinding, runtimeContext: contextReplay.runtimeContext,
      sourceIdsByProvider: contextReplay.sourceIdsByProvider,
    },
    messages,
    ...(planTodo && { planTodo: plan }),
    toolDiscoveryNotes: notes.length > 0 ? Object.fromEntries(notes) : undefined,
  };
};

const startOf = async (spec: Any, { engine, state, tooling }: Any, answer: string) => {
  const chatConfig = state.world?.agent?.chatConfig ?? {};
  const set = state.operationToolSet;
  const { allowList, approvalMode, unattended } = state.principal?.policy?.userIntervention ?? state.userInterventionConfig ?? {};
  const facts = state.modelRuntimeConfig?.modelFacts;
  return json({
    approval: { allowList, mode: approvalMode, unattended: unattended === true },
    assistantMessageId: answer,
    compression: { enabled: chatConfig.enableContextCompression ?? true, summaryRoute: spec.summarizer && (await routeFor(spec.summarizer)) },
    context: {
      materialsJson: {
        activatedStepTools: state.activatedStepTools?.map(({ manifest, ...tool }: Any) => tool),
        deferredManifests: set.deferredManifestMap,
        execution: state.plan?.execution,
        // What a turn starts with. The runtime reads the rows again, with the answer that is still empty.
        input: contextInput(engine, spec.initial, tooling.toolDiscoveryConfig),
        model: {
          agent: { chatConfig, id: state.world?.agent?.id }, facts,
          mediaCapabilities: facts?.mediaCapabilities ?? state.modelRuntimeConfig?.mediaCapabilities, searchDecision: state.world?.searchDecision,
        },
        payload: { apiMode: spec.apiMode, toolChoice: state.toolChoice },
        policy: { holdEmail: false, widgets: [], workingDirectory: state.plan?.workingDirectory },
        storedMessages: spec.stored || undefined,
      },
    },
    limits: { maxSteps: state.maxSteps ?? 0, resultMaxLength: chatConfig.toolResultMaxLength ?? 0 },
    route: await routeFor(spec.model),
    scope: { agentId: spec.agent, branchId: 'main', generation: '1', groupId: spec.group ? GROUP : undefined, historyRev: '1', topicId: spec.topic, trigger: spec.trigger, userId: USER },
    toolset: {
      catalogJson: {}, definitionsJson: set.tools ?? [], enabledIds: set.enabledToolIds,
      tools: Object.keys(set.manifestMap).map((id) => ({
        executor: set.executorMap?.[id] ?? '', identifier: id, manifestJson: set.manifestMap[id], source: set.sourceMap?.[id] ?? '',
      })),
    },
    userMessageId: spec.question,
  });
};

/** A row without the columns that hold nothing. */
const stored = (row: Any) => json(Object.fromEntries(Object.entries(row).filter(([, value]) => value != null)));
/** An answer to a card runs in an operation of its own, in Go in the same turn. */
const oneTurn = (value: Any, id: string) => JSON.parse(JSON.stringify(value).replaceAll(new RegExp(`${id}_r\\d+`, 'g'), id));

// --- one conversation ----------------------------------------------------------
/** What people see of a row. */
const text = (row: Any) => JSON.stringify([row?.content, row?.plugin?.intervention, row?.plugin?.state]);

class Conversation {
  model: Any;
  runtime: Any;
  service: Any;
  store: Any;
  states = new w.InMemoryAgentStateManager();
  constructor(private db: Any, private topic: string, private group?: string) {
    this.model = new w.MessageModel(db, USER);
    const streamEventManager = new w.InMemoryStreamEventManager();
    const service = new w.AiAgentService(db, USER, {
      runtimeOptions: { coordinatorOptions: { stateManager: this.states, streamEventManager }, queueService: null, snapshotStore: null, streamEventManager },
    });
    this.service = service;
    this.runtime = service.agentRuntimeService;
    this.store = new w.FileService(db, USER);
  }

  static async open(db: Any, topic: string, group = false) {
    w.files.assets = {};
    await db.insert(schema.topics).values({ agentId: AGENT, groupId: group ? GROUP : undefined, id: topic, userId: USER });
    return new Conversation(db, topic, group ? GROUP : undefined);
  }

  /** The messages as the runtime reads them. */
  read(options: Any): Promise<Any[]> {
    return this.model.query(
      { agentId: AGENT, groupId: this.group, topicId: this.topic, viewModelPluginState: true, ...options },
      { postProcessUrl: (path: string, file: Any) => this.store.getFileAccessUrl({ id: file.id, url: path }) },
    );
  }
  /** Keeps pictures that a message can show. */
  async attach(sides: number[]) {
    const ids: string[] = [];
    for (const [index, side] of sides.entries()) {
      const data = w.picture(side, [side % 256, 80 * index, 160]);
      const [{ id }] = await this.db.insert(schema.files).values({ fileType: 'image/png', name: `picture-${side}.png`, size: data.length, url: `files/${side}.png`, userId: USER }).returning();
      w.files.stored[await this.store.getFileAccessUrl({ id, url: `files/${side}.png` })] = data;
      ids.push(id);
    }
    return ids;
  }

  /** The rows of the topic as the database has them. */
  async rows(): Promise<Any[]> {
    const own = await this.db.select().from(schema.messages).where(eq(schema.messages.topicId, this.topic));
    const plugins = own.length > 0 ? await this.db.select().from(schema.messagePlugins).where(inArray(schema.messagePlugins.id, own.map((row: Any) => row.id))) : [];
    const byId = new Map(plugins.map((plugin: Any) => [plugin.id, plugin]));
    return own
      .map((row: Any) => ({ ...row, plugin: byId.get(row.id) }))
      .sort((a: Any, b: Any) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  }
  groups(): Promise<Any[]> {
    return this.db.select().from(schema.messageGroups).where(eq(schema.messageGroups.topicId, this.topic));
  }

  async operation(spec: Any, id: string, answer: string, question: string, messages: Any[], context: Any) {
    const builtinModels = await loadModels();
    const { model, provider } = spec.model;
    const mediaCapabilities = resolveModelMediaCapabilities({ builtinModels, model, provider }) ?? {};
    const modelFacts = await readFrozenModelFacts(
      { agent: { id: spec.agent }, mediaCapabilities, model, provider, topicId: this.topic },
      { ...createServerModelParamsProviders({ builtinModels, serverDB: this.db, userId: USER }), getUserModelRow: async () => null },
    );
    await this.runtime.createOperation({
      agentConfig: { chatConfig: spec.chatConfig ?? {}, id: spec.agent, model, params: spec.params, provider, systemRole: spec.systemRole },
      clientProtocol: 2,
      agentGroup: this.group && buildGroupAgentContext(spec.agent, { content: 'They plan a trip.', title: 'Planners' }, [
        { agentId: AGENT, role: 'supervisor', title: 'Lead' }, { agentId: MEMBER, name: 'Nasa', role: 'participant', title: 'Scout' },
      ]),
      appContext: {
        agentId: spec.agent, assistantMessageId: answer, sourceMessageId: question, topicId: this.topic, trigger: spec.trigger,
        ...(this.group && { groupId: this.group, orchestrationRole: spec.agent === MEMBER ? 'member' : 'supervisor', scope: 'group' }),
      },
      autoStart: false,
      initialContext: context,
      initialMessages: messages,
      maxSteps: spec.maxSteps,
      modelRuntimeConfig: { mediaCapabilities, model, modelFacts, provider },
      operationId: id,
      toolChoice: spec.toolChoice,
      toolSet: spec.toolSet,
      userId: USER,
      userInterventionConfig: spec.approval ?? { approvalMode: 'headless' },
      userTimezone: spec.zone,
    });
    return context;
  }

  queue() {
    return { threadId: null, topicId: this.topic, userId: USER };
  }
  /** Puts a message into the queue behind the run. */
  async steer(spec: Any, operation: string, text: string, n: number) {
    const id = `flw_${spec.id}_${n}`;
    await redisService.steerQueue.append(
      this.queue(),
      { createdAt: clock.now, followUpMode: 'steer', id, request: { agentId: AGENT, appContext: { topicId: this.topic }, prompt: text }, userId: USER },
      operation,
    );
    return { steer: { id, metadataJson: { trigger: 'chat' }, sentAtMs: String(clock.now), text, timeZone: spec.zone } };
  }

  async turn(spec: Any) {
    Object.assign(spec, { agent: spec.member ? MEMBER : AGENT, group: this.group, trigger: spec.trigger ?? 'chat' });
    seen = { before: [], iterations: [], requests: [], results: [], spec };
    for (const name of switches) {
      if (spec.env?.[name] === undefined) delete process.env[name];
      else process.env[name] = spec.env[name];
    }
    const history = await this.read({});
    const before = await this.rows();
    const known = new Set<string>(before.map((row) => row.id));
    const earlier = new Set<string>((await this.groups()).map((group) => group.id));
    clock.now += spec.pause ?? 60_000;
    const last = (await this.rows()).findLast((row) => row.role !== 'tool' || true);
    // The instruction to a member of a group, or to submit evidence, is not stored. The turn then follows the last message.
    const user = spec.unsaved
      ? { id: last.id }
      : await this.model.create({ agentId: AGENT, content: spec.prompt, groupId: this.group, files: await this.attach(spec.pictures ?? []), metadata: { trigger: 'chat' }, parentId: last?.id, role: 'user', topicId: this.topic });
    const { model, provider } = spec.model;
    const placeholder = (parentId: string, operationId: string) =>
      this.model.create({ agentId: spec.agent, content: '...', groupId: this.group, metadata: { operationId }, model, parentId, provider, role: 'assistant', topicId: this.topic });
    const first = await placeholder(user.id, spec.id);
    spec = Object.assign(spec, { question: user.id, topic: this.topic });
    const past: string[] = contextReplayMessageIds(history);
    const kept = await redisService.contextReplay.getMany(USER, past);
    const session = (id: string, messageCount: number) => ({ messageCount, sessionId: id, status: 'idle', stepCount: 0 });
    const messages = [...history, spec.unsaved ? { audioList: [], content: spec.prompt, fileList: [], id: undefined, imageList: [], role: 'user', videoList: [] } : { content: spec.prompt, id: user.id, metadata: { trigger: 'chat' }, role: 'user' }];
    // The rows as the first step reads them back, answers with tools grouped, without the answer that is still empty.
    const read = await this.read({ skipCompressedMembers: true, skipWorks: true });
    const reread = json(parse(read.filter((row) => row.id !== first.id)).flatList);
    spec.initial = process.env.RAW || spec.unsaved ? json(messages) : reread;
    // What the runtime reads once the message that is not stored is gone.
    spec.stored = spec.unsaved && reread;
    let id = spec.id;
    let context = await this.operation(spec, id, first.id, user.id, messages, {
      payload: { assistantMessageId: first.id, isFirstMessage: true, message: [{ content: spec.prompt }], parentMessageId: user.id, tools: spec.toolSet.tools },
      phase: 'user_input',
      session: session(id, messages.length),
    });

    let state: Any = await this.states.loadAgentState(id);
    let index = 0;
    const steers: { iteration: number }[] = [];
    let said = 0;
    let resumed = 0;
    for (let guard = 0; guard < 400; guard += 1) {
      const signals = (await spec.meanwhile?.({ phase: context?.phase, step: index, turn: guard })) ?? [];
      for (const signal of signals) {
        if (signal.stop) {
          // What was decided before the last step is over by now.
          if (index > 0 && seen.before.some((one: Any) => one.decision)) {
            seen.iterations.push({ at: clock.now, before: seen.before });
            seen.before = [];
          }
          seen.before.push({ stop: {} });
          await this.runtime.interruptOperation(id);
        } else seen.before.push(await this.steer(spec, id, signal.steer, (said += 1)));
      }
      seen.stop = () => this.runtime.interruptOperation(id);
      const result = await this.runtime.executeStep({ context, operationId: id, stepIndex: index });
      state = result.state;
      context = result.stepResult?.nextContext;
      index += 1;
      if (state.status === 'waiting_for_human') {
        const pending = (await this.rows()).filter((row) => !known.has(row.id) && row.plugin?.intervention?.status === 'pending');
        const decisions = await spec.decide?.(pending, resumed);
        if (!decisions?.length) break;
        resumed += 1;
        const parked = id;
        ({ context, id } = await this.resume(spec, decisions, `${spec.id}_r${resumed}`, placeholder));
        await this.service.retirePendingApprovalOperation(parked);
        state = await this.states.loadAgentState(id);
        index = 0;
        continue;
      }
      if (!this.runtime.context.shouldContinueExecution(state, context)) break;
    }
    // What is left starts a turn of its own.
    for (let n = 1; n <= said; n += 1) await redisService.steerQueue.remove(this.queue(), `flw_${spec.id}_${n}`);
    // The recording has no place for these.
    const now = new Map((await this.rows()).map((row) => [row.id, row]));
    for (const row of before) if (text(row) !== text(now.get(row.id))) throw new Error(`${spec.id} changed ${row.id} of an earlier turn`);
    return this.recording(spec, first.id, known, earlier, kept.snapshots, past, state);
  }

  /** Takes the decisions the way a client does: in an operation of their own. */
  async resume(spec: Any, decisions: Any[], id: string, placeholder: (parent: string, id: string) => Promise<Any>) {
    const resolution = `res_${spec.id}.${id.split('_r').at(-1)}`;
    const answered = decisions.find((one) => one.answer);
    const list = decisions.filter((one) => !one.answer).map((one) => ({ decision: one.approve ? 'approved' : 'rejected_continue', parentMessageId: one.row, rejectionReason: one.reason, toolCallId: one.call }));
    const anchor = decisions[0].row;
    const batch = !answered && (spec.batch ?? list.length > 1);
    const resumeToolResult = answered && {
      content: answered.answer, outcome: answered.skip ? 'skipped' : undefined, parentMessageId: answered.row, pluginState: answered.state, rejectionReason: answered.reason, toolCallId: answered.call,
    };
    const claimed = await claimApprovalResume(
      { controlToolResult: async ({ result }: Any) => ({ blocked: false, cancelled: false, result }), messageModel: this.model },
      {
        appContext: { agentId: spec.agent, groupId: this.group, topicId: this.topic }, approvalClaim: { continuationPrepared: false, continuationStarted: false, rollbackSnapshot: [] },
        approvalDecisions: list, parentMessageId: anchor, providedApprovalResolutionRequestId: resolution,
        resumeApprovals: batch ? list : undefined, resumeParentMessage: await this.model.findById(anchor), resumeToolResult,
      },
    );
    decisions.forEach((one) =>
      seen.before.push({
        decision: json({
          answer: one.answer === undefined ? undefined : { content: one.answer, stateJson: one.state }, batchSize: decisions.length, kind: one.answer === undefined ? (one.approve ? 'approve' : 'reject_continue') : one.skip ? 'skip' : 'answer',
          reason: one.reason, resolutionId: resolution, toolMessageId: one.row,
        }),
      }),
    );
    const next = await placeholder(claimed.batchApprovalAnchorId ?? anchor, id);
    const messages = (await this.read({})).filter((row: Any) => row.id !== next.id);
    const base = {
      payload: { assistantMessageId: next.id, isFirstMessage: true, message: [{ content: spec.prompt }], parentMessageId: anchor, tools: spec.toolSet.tools },
      phase: 'user_input', session: { messageCount: messages.length, sessionId: id, status: 'idle', stepCount: 0 },
    };
    const context = buildApprovalResumeContext({
      approvalOwnerAssistantId: claimed.approvalOwnerAssistantId, approvedToolEntries: claimed.approvedToolEntries, assistantMessageId: next.id, initialContext: base,
      messageCount: messages.length, operationId: id, parentMessageId: anchor, resumeApproval: batch || answered ? undefined : list[0], resumeApprovalPlugin: claimed.resumeApprovalPlugin,
      resumeApprovals: batch ? list : undefined, resumeToolResult: claimed.resolvedToolResult,
    });
    await this.operation(spec, id, next.id, anchor, messages, context);
    return { context, id };
  }

  async recording(spec: Any, answer: string, known: Set<string>, earlier: Set<string>, snapshots: Any, past: string[], state: Any) {
    const rows = (await this.rows()).filter((row) => !known.has(row.id) || row.messageGroupId);
    // A message that nobody took in waits for the next turn.
    seen.before = seen.before.filter((signal) => !signal.steer);
    // An answer opened before a compression has no request when the user stops then.
    const unasked = rows.find((row) => row.role === 'assistant' && !known.has(row.id) && row.content === '' && !row.tools && !seen.iterations.some((one) => one.assistantMessageId === row.id));
    if (seen.before.length > 0) seen.iterations.push({ assistantMessageId: seen.iterations.at(-1)?.kind === 'summary' ? unasked?.id : undefined, at: clock.now, before: seen.before });
    for (const iteration of seen.iterations) {
      const own = rows.filter((row) => row.role === 'tool' && row.parentId === iteration.assistantMessageId && row.plugin);
      const ran = seen.results.filter((one) => one.answer === iteration.assistantMessageId || own.some((row) => row.id === one.answer));
      const place = (row: Any) => ran.findIndex((one) => one.call === row.plugin.toolCallId);
      const order = [...own].sort((a, b) => (place(a) + 1 || 1e6) - (place(b) + 1 || 1e6));
      if (own.length > 0)
        iteration.toolResults = order.map((row) => {
          const result = ran.find((one) => one.call === row.plugin.toolCallId)?.result;
          return json({
            content: result?.content ?? row.content, error: result ? (result.error ?? null) : undefined, messageId: row.id,
            pluginState: result ? (result.state ?? null) : undefined, success: result ? result.success === true : undefined, toolCallId: row.plugin.toolCallId,
          });
        });
    }
    // The message belongs to the first request that shows it.
    for (const row of rows.filter((one) => one.role === 'user' && one.metadata?.steer)) {
      const shown = seen.iterations.find((iteration) => iteration.assistantMessageId && row.createdAt <= iteration.at);
      if (shown) shown.userMessageId = row.id;
    }
    const input = json({
      assets: w.files.assets, commit: revision, env: Object.fromEntries(switches.map((name) => [name, spec.env?.[name] ?? null])), iterations: seen.iterations, op: spec.id,
      snapshots: Object.fromEntries(past.map((id) => [id, snapshots[id] ?? null])), start: await startOf(spec, seen.first, answer), v: 1,
    });
    const requests = seen.requests.map(({ params, reply, ...request }) => request);
    const groups = (await this.groups()).filter((group) => !earlier.has(group.id));
    return {
      groups: groups.map((group) =>
        stored({ content: group.content, messageIds: rows.filter((row) => row.messageGroupId === group.id).map((row) => row.id), metadata: group.metadata }),
      ),
      input, name: spec.name, requests, status: state.status,
      rows: oneTurn(rows
        // A message that came too late to join got a turn of its own.
        .filter((row, index) => !known.has(row.id) && row.id !== spec.question && !rows.slice(0, index + 1).some((one) => one.role === 'user' && one.id !== spec.question && !known.has(one.id) && !one.metadata?.steer))
        .map(({ plugin, ...row }) =>
          stored({
            content: row.content, error: row.error, id: row.id, metadata: row.metadata ?? {}, model: row.model, parentId: row.parentId,
            plugin: plugin && stored({
              apiName: plugin.apiName, arguments: plugin.arguments, error: plugin.error, identifier: plugin.identifier, intervention: plugin.intervention, state: plugin.state,
              toolCallId: plugin.toolCallId, type: plugin.type,
            }),
            provider: row.provider, reasoning: row.reasoning, role: row.role, search: row.search, tools: row.tools, usage: row.usage,
          }),
        ), spec.id),
    };
  }
}

module.exports = { AGENT, Conversation, GROUP, MEMBER, setWindow };
