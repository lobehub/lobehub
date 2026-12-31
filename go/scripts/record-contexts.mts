/**
 * Runs LobeHub's context engine on random conversations, step by step, and
 * records what it returns as the reference for pkg/contextengine. Each
 * line is one request; the snapshot of a step is part of the next one's input.
 * Lines with a "helper" are calls of the functions around the engine.
 *
 *   TZ=UTC tsx scripts/record-contexts.mts <seed> <conversations> [full] [long] [flood] [edge] [memory] [documents] [libraries] [captures] > contexts.jsonl
 *
 * With "full" every stage's messages are written instead of their digest, and
 * the result. "long" and "flood" record only histories that need trimming,
 * "edge" those whose size is close to where trimming starts. With "memory" a
 * message is not stored, and the steps have the form they have in memory then.
 * With "documents" the agent loses documents while a turn runs that uses them,
 * and with "libraries" a library that most of the tool calls do not read.
 * With "captures" most tool calls take a picture of the screen.
 */
import path from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

import { Cases, DOCS, effortRequests, HELD, SKILL_TEXT } from './context-cases.mts';
import { legacy } from './legacy-modules.mts';

type Any = any;

const root = path.resolve(import.meta.dirname, '../..');
const [seed, count, ...modes] = process.argv.slice(2);
const full = modes.includes('full');
const load = legacy(root);

let now = 0;
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...args: Any[]) {
    super(...((args.length > 0 ? args : [now]) as [number]));
  }
  static now() {
    return now;
  }
} as DateConstructor;
globalThis.fetch = async () => {
  throw new Error('no network');
};
console.error = () => {};

const { serverMessagesEngine } = load('apps/server/src/modules/Mecha/ContextEngineering/index.ts');
const { ContextEngine } = load('packages/context-engine/src/pipeline.ts');
const { contextReplayMessageIds, getSlicedMessages, withContextReplays } = load('packages/context-engine/src/index.ts');
const { stripAssistantReasoningForReplay } = load('packages/agent-runtime/src/utils/replay.ts');
const { extractSkillImportRoutes } = load('packages/context-engine/src/providers/SkillImportRouteInjector.ts');
const { combineDocuments } = load('packages/context-engine/src/providers/AgentDocumentInjector/shared.ts');
const { formatAgentDocumentChanges } = load('packages/context-engine/src/providers/AgentDocumentInjector/indexSnapshot.ts');
const { normalizeBuiltinToolIdentifier, renamedBuiltinTools } = load('packages/types/src/index.ts');
const { createToolActivationResolver } = load('apps/server/src/modules/AgentRuntime/adapters/serverToolActivationContext.ts');
const { channelProgressReminder } = load('apps/server/src/modules/AgentRuntime/adapters/channelProgressReminder.ts');
const { createFrozenModelParamsProviders, resolveModelParams } = load('packages/mecha/src/modelParams/index.ts');
// Not exported, so it is taken from the source.
const builder = readFileSync(`${root}/apps/server/src/modules/AgentRuntime/adapters/serverCallLlmContextBuilder.ts`, 'utf8');
const todoSource = builder.slice(builder.indexOf('const TODO_MUTATION_APIS'), builder.indexOf('export interface ServerCallLlmContextBuildResult'));
const hasTrailingTodoMutation = new Function(`${stripTypeScriptTypes(todoSource)}; return hasTrailingTodoMutation;`)();
const TODO_REMINDER_INTERVAL = Number(/TODO_REMINDER_INTERVAL = (\d+)/.exec(builder)![1]);

const helper = async (name: string, args: Any, run: (...args: Any[]) => unknown) => {
  const given = roundTrip(args);
  let out: unknown;
  try {
    out = (await run(...roundTrip(given))) ?? null;
  } catch (error) {
    out = { error: (error as Error).message };
  }
  process.stdout.write(`${JSON.stringify({ args: given, helper: name, out })}\n`);
};
const modelParams = (request: Any, facts: Any) =>
  helper('modelParams', [request, facts], async (given, facts) => {
    const { capabilities, enableAgentMode, historyCount, modelDisplayName, modelKnowledgeCutoff, preserveThinkingForPayload, resolvedExtendParams, shouldReplayAssistantReasoning, stream } =
      await resolveModelParams(given, createFrozenModelParamsProviders(facts));
    return {
      capabilities: Object.fromEntries(Object.entries(capabilities).map(([key, can]: Any) => [key, can(given.model, given.provider)])),
      enableAgentMode, historyCount, modelDisplayName, modelKnowledgeCutoff, preserveThinkingForPayload, resolvedExtendParams, shouldReplayAssistantReasoning, stream,
    };
  });
/** Calls the small functions with the history a conversation ended with. */
const helpers = async (cases: Cases, messages: Any[], snapshots: Any) => {
  const step = cases.int(21);
  const some = messages.slice(-4);
  await helper('stripReasoning', [some], stripAssistantReasoningForReplay);
  await helper('injectTodos', [messages.slice(-2), step], (list, index) => hasTrailingTodoMutation(list) || index % TODO_REMINDER_INTERVAL === 0);
  await helper('messageIds', [some], contextReplayMessageIds);
  await helper('withReplays', [some, Object.fromEntries(Object.entries(snapshots).slice(-1))], withContextReplays);
  await helper('slice', [messages.slice(-8).map(({ children, content, metadata, ...rest }: Any) => rest), cases.chance(0.9), cases.pick([0, -1, 1, 2, 3, 5])], (list, enableHistoryCount, historyCount) => getSlicedMessages(list, { enableHistoryCount, historyCount }));
  // A prompt that is not stored has rules of its own, for all that the run did since.
  if (messages.some(({ id, role }) => role === 'user' && !id))
    for (const historyCount of [1, 2, 3, 5, 8]) {
      const list = messages.slice(-cases.pick([8, 14, 30]));
      await helper('slice', [list.map(({ children, content, metadata, ...rest }: Any) => ({ ...rest, ...(metadata && { metadata: { compare: metadata.compare, agentCouncil: metadata.agentCouncil } }) })), true, historyCount], (list, enableHistoryCount, historyCount) => getSlicedMessages(list, { enableHistoryCount, historyCount }));
    }
  for (let i = 0; i < 6; i++)
    await helper('progressReminder', [cases.silence()], channelProgressReminder);
  for (let i = 0; i < 6; i++)
    await helper('skillRoutes', [`${cases.some(5, cases.address, 1).join(' ')} ${cases.pick(['', '', 'install'])}`], (given) => extractSkillImportRoutes(given).map((route: Any) => [route.method, route.url, route.identifier ?? route.type ?? '']));
  for (let i = 0; i < 5; i++) {
    const [request, facts] = cases.modelRequest();
    await modelParams(request, facts);
  }
};
/** What a request says about the tools activated since the run started. */
const activationContext = async (input: Any, messages: Any[], steps: Any[], initial: unknown) => {
  const { contextReplay, toolsConfig = {}, ...rest } = input;
  const manifests = Object.fromEntries((toolsConfig.manifests ?? []).map((manifest: Any) => [manifest.identifier, manifest]));
  const resolve = createToolActivationResolver(
    { activatedStepTools: steps, ...(initial ? { operationToolSet: { enabledToolIds: initial } } : {}) }, { enabledToolIds: toolsConfig.tools ?? [], promptManifestMap: manifests },
    withCapabilities({ ...rest, contextReplay, toolsConfig }), messages);
  let out: unknown = null;
  trace = [];
  try {
    out = (await resolve?.()) ?? null;
  } catch (error) {
    out = String((error as Error).message);
  }
  return { initial, out, steps };
};

let previous: Any = { messages: [] };
/** Leaves out what the line before has too: a conversation repeats itself in every step. */
const compact = (input: Any) => {
  const before = previous;
  previous = input;
  const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const same = Object.keys(input).filter((key) => key !== 'messages' && equal(input[key], before[key]));
  const changed = input.messages.findIndex((message: unknown, index: number) => !equal(message, before.messages[index]));
  const keptMessages = changed < 0 ? input.messages.length : changed;
  return { input: { ...Object.fromEntries(Object.entries(input).filter(([key]) => !same.includes(key))), messages: input.messages.slice(keptMessages) }, keptMessages, same };
};

const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 12);

const stages = new Map<string, number>();
let trace: [string, string][] = [];
let literalMark: string | undefined;
const { process: run } = ContextEngine.prototype;
ContextEngine.prototype.process = function (this: Any, input: Any) {
  let last = '';
  const processors = this.processors.map((own: Any) => ({
    name: own.name,
    process: async (context: Any) => {
      const next = await own.process(context);
      literalMark ??= next.metadata.conversationLiteralMark;
      const after = JSON.stringify([next.messages, next.metadata]);
      if (after !== last) {
        last = after;
        stages.set(own.name, (stages.get(own.name) ?? 0) + 1);
        trace.push([own.name, full ? after : digest(after)]);
      }
      return next;
    },
  }));
  return run.call(Object.assign(Object.create(Object.getPrototypeOf(this)), this, { processors }), input);
};

const roundTrip = (value: Any) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

const withCapabilities = ({ capabilities, ...input }: Any) => ({ ...input, ...(capabilities && { capabilities: Object.fromEntries(Object.entries(capabilities).map(([key, can]) => [key, () => can])) }) });

const build = async (input: Any, revoked: Set<string>, held?: Record<string, string[]>, deleted?: string[]) => {
  const asked: string[][] = [];
  const named: string[][] = [];
  const findHeldDocuments = async (ids: string[]) => { named.push(ids); return Object.fromEntries(Object.entries(held!).filter(([id]) => ids.includes(id))); };
  const lost: string[][] = [];
  const findDeletedSources = async (ids: string[]) => { lost.push(ids); return ids.filter((id) => deleted!.includes(id)); };
  let reset: Any;
  trace = [];
  literalMark = undefined;
  try {
    const result = await serverMessagesEngine({
      ...withCapabilities(input),
      ...(input.contextReplay && { contextReplay: { ...input.contextReplay, ...(held && { findHeldDocuments }), ...(deleted && { findDeletedSources }), onHistoryReset: (value: Any) => (reset = value), validateSources: async (ids: string[]) => { asked.push(ids); return ids.filter((id) => revoked.has(id)); } } }),
    });
    return { asked, named, lost, reset, result: roundTrip(result), mark: literalMark, trace };
  } catch (error) {
    return { asked, named, lost, error: String((error as Error).message), mark: literalMark, reset, trace };
  }
};

/** Rows from the database carry Date objects; the JSON the Go engine gets has text. */
const withDates = (value: Any, key = ''): Any => {
  // These two are stored as JSON and hold text in LobeHub as well.
  if (key === 'agentDocumentChanges' || key === 'planTodo') return value;
  if (typeof value === 'string' && ['createdAt', 'updatedAt', 'capturedAt'].includes(key) && /^\d{4}-\d\d-\d\dT.*Z$/.test(value)) return new Date(value);
  if (Array.isArray(value)) return value.map((item) => withDates(item));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, withDates(item, name)]));
  return value;
};

/** What a run goes on with while it does not read its rows again. */
const inMemory = (message: Any): Any => {
  const { content, id, plugin, pluginState, reasoning, role, tool_call_id, tools } = message;
  if (role === 'tool') return { content, id, ...(plugin && { plugin: { ...plugin, id: tool_call_id } }), pluginState, role, tool_call_id };
  if (role !== 'assistant') return message;
  const calls = tools?.map((tool: Any) => ({ function: { arguments: tool.arguments, name: [tool.identifier, tool.apiName, tool.type].filter(Boolean).join('____') }, id: tool.id, type: 'function' }));
  return { content, id, model: 'gpt-5.5', provider: 'openai', reasoning, role, tool_calls: calls };
};

/** Calls that quote no library, except the last ones. */
const LIBRARY_CALLS = [
  ['builtin-knowledge-base', 'deleteKnowledgeBase'], ['lobe-knowledge-base', 'deleteKnowledgeBase'], ['builtin-knowledge-base', 'listKnowledgeBases'], ['lobe-agent-documents', 'addFiles'],
  ['builtin-calculator', 'evaluate'], ['lobe-calculator', 'solve'], ['lobe-activator', 'activateTools'], ['lobe-web-browsing', 'search'], ['lobe-user-interaction', 'askUserQuestion'],
  ['builtin-knowledge-base', 'searchKnowledgeBase'], ['lobe-knowledge-base', 'readKnowledge'], ['lobe-agent-documents', 'readDocument'], ['lobe-agent', 'callSubAgent'],
];

/** The same rows, but their calls are mostly of the ones above. */
const aboutLibraries = (cases: Cases) => {
  const calls = new Map<unknown, readonly string[]>();
  const callOf = (id: unknown) => {
    if (!calls.has(id)) calls.set(id, LIBRARY_CALLS[cases.int(cases.chance(0.95) ? LIBRARY_CALLS.length - 4 : LIBRARY_CALLS.length)]);
    return calls.get(id)!;
  };
  const rename = (call: Any, id: unknown) => {
    const [identifier, apiName] = callOf(id);
    return call.function ? { ...call, function: { ...call.function, name: `${identifier}____${apiName}` } } : { ...call, apiName, identifier };
  };
  return (message: Any): Any => ({
    ...message,
    ...(message.role === 'assistant' && !message.agentId && cases.chance(0.9) && { agentId: cases.chance(0.98) ? 'agt_main' : 'agt_two' }),
    ...(message.plugin && { plugin: rename(message.plugin, message.tool_call_id ?? message.id) }),
    ...Object.fromEntries(['tools', 'tool_calls'].filter((key) => message[key]).map((key) => [key, message[key].map((call: Any) => rename(call, call.id))])),
    ...(message.children && { children: message.children.map((child: Any) => ({ ...child, ...(child.tools && { tools: child.tools.map((call: Any) => rename(call, call.id)) }) })) }),
  });
};

/** The same rows, but most of their calls take a picture of the screen. */
const asCaptures = (cases: Cases) => {
  const captures = new Map<unknown, boolean>();
  const isCapture = (id: unknown) => {
    if (!captures.has(id)) captures.set(id, cases.chance(0.7));
    return captures.get(id)!;
  };
  const rename = (call: Any, id: unknown) => {
    if (!isCapture(id)) return call;
    return call.function ? { ...call, function: { ...call.function, name: 'builtin-computer-use____screenshot' } } : { ...call, apiName: 'screenshot', identifier: 'builtin-computer-use' };
  };
  const state = (own: Any) => ({
    ...own,
    ...(cases.chance(0.9) && { images: cases.some(2, () => ({ mediaType: 'image/png', url: cases.pick(['https://cdn.example.com/s.png', 'https://cdn.example.com/t.png']) }), 1) }),
    ...(cases.chance(0.8) && { output: { artifacts: cases.pick<Any>([[{ file_path: `/runs/${cases.int(100)}.png` }], [{ content_type: 'image/png' }, { file_path: '/runs/b.png' }], [{ file_path: 7 }], []]) } }),
  });
  return (message: Any): Any => {
    const id = message.tool_call_id ?? message.id;
    return {
      ...message,
      ...(message.role === 'tool' && isCapture(id) && { ...(message.plugin && { plugin: rename(message.plugin, id) }), pluginState: state(message.pluginState) }),
      ...Object.fromEntries(['tools', 'tool_calls'].filter((key) => message[key]).map((key) => [key, message[key].map((call: Any) => rename(call, call.id))])),
      ...(message.children && { children: message.children.map((child: Any) => ({ ...child, ...(child.tools && { tools: child.tools.map((call: Any) => rename(call, call.id)) }) })) }),
    };
  };
};

const conversation = async (cases: Cases, name: string) => {
  const memory = modes.includes('memory');
  const losing = modes.includes('documents');
  const library = modes.includes('libraries');
  const long = modes.includes('long') || cases.chance(0.12) || (modes.includes('captures') && cases.chance(0.5));
  const replay = losing || library || cases.chance(0.6);
  cases.webby = cases.chance(0.3);
  cases.files = cases.chance(0.4);
  if (modes.includes('flood')) cases.flood = 1;
  cases.linked = cases.chance(0.08);
  cases.reading = losing || cases.chance(0.08);
  cases.unwritten = cases.chance(0.4);
  const parts = cases.parts();
  const rich = cases.pick([0.03, 0.15, 0.15, 0.4]);
  let input = { ...cases.input(rich), renamedTools: renamedBuiltinTools() };
  if (cases.linked) input = { ...input, enableHistoryCount: true, historyCount: 1 + cases.int(4) };
  if (cases.reading) input = { ...input, revokedDocumentReads: cases.pick([[{ agentId: 'agt_three', documentIds: ['doc_1'] }], [{ documentIds: [] }], cases.revokedReads()]) };
  const withDocuments = () => ({ agentDocuments: cases.chance(0.3) ? cases.library() : [...DOCS, 'doc_5', 'doc_6'].map((id) => ({ ...cases.document(), id, ...(cases.chance(0.7) && { policyLoad: cases.pick(['always', 'progressive']) }) })) });
  if (losing) input = { ...input, ...withDocuments(), agentGroup: undefined, enableAgentMode: cases.chance(0.9) };
  const group = !!input.agentGroup;
  const size = long ? cases.pick([3000, 20_000]) : 0;
  let messages = cases.history(long ? 45 + cases.int(40) : cases.int(library ? 4 : 9), group, size);
  if (modes.includes('edge')) {
    const skill = `${SKILL_TEXT}\n${cases.filler(cases.pick([500, 5000, 20_000]))}`;
    messages = cases.atTrimLimit(cases.history(25 + cases.int(20), group, 3000), group, skill);
    const enabledSkills = [{ activated: cases.chance(0.85), content: skill, description: 'First', identifier: 'skl_a', name: 'Alpha' }];
    input = { ...input, enableAgentMode: cases.pick([true, undefined]), enableHistoryCount: undefined, enableStaleToolResultTrim: undefined, skillsConfig: { enabledSkills } };
  }
  // What the size of the results needs to matter.
  if (messages.length > 500) input = { ...input, enableAgentMode: undefined, enableHistoryCount: undefined, enableStaleToolResultTrim: undefined };
  const adapt = library ? aboutLibraries(cases) : modes.includes('captures') ? asCaptures(cases) : (message: Any) => message;
  if (modes.includes('captures')) messages = messages.map(adapt);
  if (library) {
    input = { ...input, agentGroup: undefined, knowledge: { fileContents: [], knowledgeBases: [{ id: 'kb_1', name: 'Tea' }, ...(cases.chance(0.5) ? [{ id: 'kb_2', name: 'Coffee' }] : [])] } };
    messages = messages.map(adapt);
  }
  if (memory) messages.push({ content: 'Speak next.', role: 'user' });
  const snapshots: Record<string, Any> = {};
  const revoked = new Set<string>();
  // A deleted document cannot be looked up any more.
  let held = replay && cases.chance(0.9) ? { ...HELD } : undefined;
  const gone = new Set<string>();
  // A host from before the question does not tell which ones were deleted.
  const tells = replay && (!library || cases.chance(0.9));
  const deleted = () => (tells ? [...gone] : undefined);
  let resetHistory = false;
  const steps = 1 + cases.int(replay ? 7 : 3);
  const tools = cases.chance(0.3) ? cases.activatable() : undefined;
  if (tools) input = { ...input, provider: cases.pick(['openai', 'deepseek', 'anthropic']), systemRole: cases.pick(['Hi', undefined]), toolsConfig: tools.config() };
  if (tools && cases.chance(0.3)) input = { ...input, agentAccountContext: parts.agentAccountContext() };
  const initial = tools?.config().tools;
  const activated: Any[] = [];
  for (let step = 0; step < steps; step++) {
    cases.tick(cases.pick([1000, 400_000, 4_000_000]));
    now = cases.clock;
    const invocationId = cases.id('inv');
    const given: Any = roundTrip({
      ...input,
      ...(cases.chance(0.15) && { skillChanges: cases.changesFor(messages, cases.skillChange) }),
      ...(cases.chance(0.15) && { sandboxChanges: cases.changesFor(messages, () => cases.words(3)) }),
      ...(cases.chance(losing ? 0.4 : 0.15) && { agentDocumentChanges: cases.changesFor(messages, cases.documentChange) }),
      messages: replay ? withContextReplays(messages, snapshots) : messages,
      ...(replay && {
        contextReplay: {
          actorId: cases.pick(['agt_main', 'agt_main', 'agt_main', 'agt_two']), executionBinding: cases.pick([undefined, { agentDeviceId: null, executionTarget: 'device', topicDeviceId: 'dev_1' }]), invocationId,
          runtimeContext: cases.opt(0.6, { deviceId: () => 'dev_1', environment: () => cases.pick(['device', 'sandbox']), replyLanguage: () => 'zh-CN' }),
          sourceIdsByProvider: { ProjectContextInjector: cases.pick([[], ['project:p1']]), TaskManagerContextInjector: cases.pick([[], ['task:t1']]) },
          ...(resetHistory && { resetHistory }), ...cases.opt(0.03, { revokedSourceIds: () => [cases.pick(['file:file_1', 'document-read:doc_1', 'topic:tpc_1'])], sessionKey: () => 'fixed-session' }),
        },
      }),
    });
    resetHistory = false;
    const record = async (label: string, given: Any) => {
      const { result, ...out }: Any = await build(given, revoked, held, deleted());
      const activation = tools && result && (await activationContext(given, result.messages, activated, cases.chance(0.95) ? initial : null));
      // The last digest covers the result.
      const line = { name: `${name}.${step}${label}`, now, revoked: [...revoked], ...(held && { held }), ...(tells && { deleted: deleted() }), ...compact(given), ...out, ...(full && { result }), ...(activation && { activation }) };
      process.stdout.write(`${JSON.stringify(line)}\n`);
      return { ...out, result };
    };
    const out: Any = await record('', given);
    if (cases.chance(0.2)) {
      const dated = await build(withDates(given), revoked, held, deleted());
      const [a, b] = [out, dated as Any].map((built) => JSON.stringify(built.result?.messages ?? built.error));
      if (a !== b) {
        let at = 0;
        while (a[at] === b[at]) at++;
        dateDifferences.push(`${name}.${step}: ${a.slice(Math.max(0, at - 60), at + 60)} | ${b.slice(Math.max(0, at - 60), at + 60)}`);
      }
    }
    const snapshot = out.result?.metadata.contextReplaySnapshot;
    if (snapshot) {
      snapshots[invocationId] = snapshot;
      if (cases.chance(0.02)) snapshots[invocationId] = { ...snapshot, toolDefinitions: undefined };
      if (cases.chance(0.06)) snapshots[invocationId] = { ...snapshot, invalidated: true };
      // A retry sends what was sent before, whatever has changed since.
      if (cases.chance(0.15)) {
        const changed = cases.chance(0.5) ? { ...given, ...roundTrip(cases.opt(0.1, parts)) } : given;
        await record('-retry', { ...changed, contextReplay: { ...given.contextReplay, committedSnapshot: cases.chance(0.03) ? { ...snapshot, invocationId: 'inv_other' } : snapshots[invocationId] } });
      }
    }

    // What happens until the next request.
    const next = cases.turn(group, size, invocationId, messages.at(-1)?.id, tools && cases.chance(0.7) ? tools.activate() : undefined);
    messages = [...messages, ...(memory ? next.map(inMemory) : next).map(adapt)];
    const last = messages.findLast((message) => message.plugin?.apiName === 'activateTools');
    if (tools && last && !activated.some((step) => step.afterToolCallId === last.tool_call_id))
      activated.push(...(last.pluginState?.activatedTools ?? []).map((tool: Any) => ({ identifier: normalizeBuiltinToolIdentifier(tool.identifier) })).filter((tool: Any) => !activated.some((step) => step.id === tool.identifier)).map((tool: Any) => ({ afterToolCallId: cases.chance(0.95) ? last.tool_call_id : undefined, id: tool.identifier })));
    if (tools && cases.chance(0.06)) tools.change();
    if (tools) input = { ...input, toolsConfig: tools.config() };
    if (cases.chance(losing ? 0.15 : 0.4)) messages.push(losing ? { ...cases.user(group), content: ` ${cases.pick(['hello', 'report', '2026'])} ${cases.words(3)}` } : cases.user(group));
    if (cases.chance(cases.reading ? 0.4 : library ? 0.02 : 0.1)) messages.push(cases.special(group));
    if (cases.chance(0.05)) messages.splice(cases.int(messages.length), 1);
    if (cases.chance(0.05) && messages.length > 3) {
      const compressedMessages = messages.splice(0, 1 + cases.int(messages.length - 2));
      messages.unshift({ compressedMessages, content: cases.words(5), id: cases.id('msg'), metadata: cases.pick([{}, { withheldDocumentReads: ['doc_1'] }]), role: 'compressedGroup' });
    }
    if (cases.chance(0.5)) {
      const key = cases.pick(Object.keys(parts));
      input = { ...input, [key]: cases.chance(0.25) ? undefined : parts[key]() };
    }
    if (cases.chance(0.06)) input = { ...input, ...cases.pick([{ model: 'other-model', provider: 'openai' }, { provider: 'anthropic' }, { forceFinish: true }]) };
    if (cases.chance(0.1)) revoked.add(cases.pick(['doc_1', 'doc_2'].flatMap((id) => [`document:${id}`, `document-read:${id}`]).concat([`document:${DOCS[3]}`, 'document:docs_3c', 'file:file_1', 'file:file_2', 'knowledgeBase:kb_1', 'memory:contexts:mem_2', 'topic:tpc_1', 'project:p1', 'task:t1', 'goal:goal_1', 'document-read:file_1', 'tool:lobe-message'])));
    if (library && cases.chance(0.6)) {
      const lost = `knowledgeBase:${cases.pick(['kb_1', 'kb_1', 'kb_2'])}`;
      revoked.add(lost);
      if (cases.chance(0.85)) gone.add(lost);
    }
    const sources = out.asked?.flat() ?? [];
    if (losing && cases.chance(0.4)) revoked.add(cases.pick([...DOCS, 'd3', 'd70'].map((id) => `document:${id}`)));
    if (cases.chance(0.05) && sources.length > 0) revoked.add(cases.pick(sources));
    if (cases.reading && cases.chance(0.3)) revoked.add(cases.pick(sources.filter((source: string) => source.startsWith('document-read:')).concat('document-read:doc_2')));
    if (held) held = Object.fromEntries(Object.entries(held).filter(([, ids]) => !ids.some((id) => revoked.has(`document:${id}`)) || cases.chance(0.7)));
    if (cases.chance(0.02)) resetHistory = true;
  }
  if (cases.chance(0.5)) await helpers(cases, messages, snapshots);
};

/** More documents than a request lists. */
const libraries = async (cases: Cases) => {
  const updatedAt = () => cases.pick([cases.date(cases.int(9e9)), cases.date(cases.int(9e9)), cases.date(1000), undefined]);
  for (const [loose, folders, changes] of [[99, 49, 49], [100, 50, 50], [101, 50, 51], [100, 51, 90], [130, 60, 120], [0, 53, 51], [104, 0, 55], [3, 2, 1]]) {
    const document = (id: string, more: Any = {}) => ({ contentCharCount: cases.int(20_000), filename: `${id}.md`, id, updatedAt: updatedAt(), ...cases.opt(0.1, { createdAt: () => cases.date(0), sourceType: () => 'web' }), ...more });
    const docs = [
      ...Array.from({ length: loose }, (_, i) => document(`d${i}`)),
      ...Array.from({ length: folders * 2 }, (_, i) => document(`f${i}`, { folderTitle: `F${i % folders}`, parentId: `p${i % folders}`, sourceType: undefined, ...(i % 3 === 0 && { parentKind: 'document' }) })),
    ];
    const checked = cases.pick([undefined, [], [...docs.map(({ id }) => id), ...Array.from({ length: folders }, (_, i) => `p${i}`)].filter(() => cases.chance(0.9))]);
    await helper('documents', [docs, cases.date(500), checked], (docs, runStartedAt, checked) => combineDocuments(docs, { injectableRefs: checked && new Set(checked), runStartedAt }));
    const kinds = cases.pick([['created'], ['edited', 'created'], ['created', 'deleted', 'edited']]);
    const change = (_: unknown, i: number) => ({ id: `d${i}`, kind: cases.pick(kinds), title: `T${i}`, ...cases.opt(0.8, { contentCharCount: () => cases.int(20_000), updatedAt: () => cases.date(cases.int(9e9)) }) });
    await helper('documentChanges', [Array.from({ length: changes }, change)], formatAgentDocumentChanges);
  }
};

/** Documents that are cut to their limit, with every kind of text tokenx tells apart. */
const limits = async (cases: Cases) => {
  const pieces = ['word', 'extraordinarily', '中文', '日本語のテキスト', 'カタカナ', '한국어', 'Größe', 'élève', 'żółć', 'привет', 'καλημέρα', '👍', '👨‍👩‍👧', '😀😃😄😁😆', '1234567', '...', '!?', '----------', ' ', '  ', '\n', '\n\n  ', '\t', '\u00A0', '，。', 'a😀b中c', '\uD83D', ''];
  for (let i = 0; i < 120; i++) {
    const content = Array.from({ length: cases.int(30) }, () => cases.pick(pieces)).join(cases.pick(['', ' ']));
    const maxTokens = cases.pick([0, 0.5, 1, 2, 3, 5, 8, 13, 13.5, 21, -1]);
    const document = { content, filename: 'a.md', id: 'd', loadRules: { maxTokens }, policyLoad: 'always', policyLoadFormat: cases.pick(['file', 'raw']) };
    await helper('documents', [[document], cases.date(500)], (documents, runStartedAt) => combineDocuments(documents, { runStartedAt }));
  }
};

const dateDifferences: string[] = [];
const cases = new Cases(Number(seed));
for (let i = 0; i < Number(count); i++) await conversation(cases, `${seed}.${i}`);
for (let i = 0; i < Math.max(1, Number(count) / 100); i++) await libraries(cases);
if (Number(count) >= 100) await limits(cases);
for (const [request, facts] of effortRequests()) await modelParams(request, facts);
process.stderr.write(`${JSON.stringify({ dateDifferences, stages: Object.fromEntries(stages) }, null, 1)}\n`);
