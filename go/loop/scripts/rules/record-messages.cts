/** What the agent reads from its history and how it stores tool results. */
const { FALSY, NOW, chance, int, load, maybe, pick, record, rounds, some } = require('./kit.cts');

const selectors = load('packages/agent-runtime/src/utils/messageSelectors.ts');
const files = load('packages/agent-runtime/src/utils/discoveredAgentFiles.ts');
const { persistActivatedTools } = load('packages/agent-runtime/src/executors/persistActivatedTools.ts');
const { selectEffectiveToolManifestMap } = load('packages/agent-runtime/src/utils/operationToolSet.ts');
const { redactResultForEvents } = load('packages/agent-runtime/src/utils/redactResultForEvents.ts');
const { callToolsBatch } = load('packages/agent-runtime/src/executors/tool.ts');
const { createToolMessage } = load('packages/agent-runtime/src/executors/toolPersistence.ts');
const { resolveBlockedTools } = load('packages/agent-runtime/src/executors/resolveTools.ts');
const { settleAbortedToolRows } = load('packages/agent-runtime/src/executors/abortedToolRows.ts');
const now = new Date(NOW).toISOString();

const CALLS = [['lobe-agent', 'createTodos'], ['lobe-agent', 'updateTodos'], ['lobe-agent', 'clearTodos'], ['lobe-agent', 'updateTodos'], ['lobe-agent', 'other'], ['web', 'createTodos'], ['builtin-skills', 'activateSkill'], ['lobe-skills', 'activateSkill'], ['lobe-activator', 'activateTools'], ['lobe-activator', 'activateTools'], ['lobe-activator', 'activateSkill'], ['builtin-skills', 'activateTools'], ['web', ''], ['web', 'activateSkill']];
const IDS = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5'];
const todos = () => {
  const items = some(3, () => ({ text: pick(['a', 'b']), status: chance(0.95) ? pick(['todo', 'processing', 'completed']) : pick(['done', undefined]) }));
  return pick([items, { items }, { items, updatedAt: 'then' }, { items, updatedAt: '' }, { items, updatedAt: 5 }, { items: 'x' }, null, 'x', [{ text: 5, status: 'todo' }], ['x']]);
};
const skill = () => maybe({ id: () => pick(['s1', 's2', '']), name: () => pick(['One', 'Two', 'Three', '']), description: () => 'd' }, 0.8);
const stateOf = () => pick([
  () => maybe({ todos }, 0.8), skill, skill, () => maybe({ activatedSkills: () => some(3, skill), activatedTools: () => some(3, () => maybe({ identifier: () => pick(['web', 'files', 'mail', '']) }, 0.95)) }, 0.8), () => undefined, () => [], () => 'x',
])();
const call = () => {
  const [identifier, apiName] = pick(CALLS);
  return { ...maybe({ id: () => pick(IDS), apiName: () => apiName }, 0.93), identifier };
};
const flat = () => {
  const { id, ...plugin } = call();
  return { role: 'tool', plugin, tool_call_id: id, pluginState: stateOf() };
};
const message = (depth: number): any => pick([
  () => ({ role: chance(0.3) ? 'user' : 'assistant', content: 'x' }), flat, flat, flat,
  () => ({ role: pick(['assistantGroup', 'supervisor']), children: some(2, () => maybe({ tools: () => some(3, () => ({ ...call(), ...maybe({ result: () => ({ state: stateOf() }) }, 0.9) })) }, 0.9)) }),
  () => ({ role: 'assistant', ...maybe({ tools: () => some(2, call), tool_calls: () => some(2, () => ({ function: { name: pick(['web', 'web____search', 'web____createTodos', 'web____', 'websites____x', '']) } })) }) }),
  () => (depth > 0 ? { role: 'compressedGroup', compressedMessages: some(3, () => message(depth - 1)) } : flat()),
])();
const history = () => some(6, () => message(2));

const LONG = 'long '.repeat(5000);
const PATHS = ['/r/AGENTS.md', '/r/a/AGENTS.md', '/r/"q"/CLAUDE.md'];
const found = () => ({ name: pick(['Lint', 'lint', 'LINT ', 'Test']), description: 'does', location: '/r/skill' });
const pending = () => ({ ...maybe({ deviceId: () => pick(['d1', 'd1', 'd2']) }, 0.97), dirs: some(2, () => pick(['/r', '/r/a', '/r/b'])), instructions: some(3, () => ({ content: chance(0.85) ? pick(['short', 'other', '']) : pick([LONG, `${LONG}😀`]), path: pick(PATHS), source: pick(['project', 'a"b']) })), skills: some(3, found) });
const reported = () => ({ deviceId: pick(['d1', 'd1', 'd2']), dirs: some(3, () => pick(['/r', '/r/a', '/r/b'])), instructionPaths: some(3, () => pick(PATHS)), skills: some(3, found) });
const discovering = () => ({ content: pick(['text', '', null]), success: chance(0.9), state: { other: 1, ...maybe({ agentFileDiscovery: pending }, 0.95), ...maybe({ kept: () => 2 }) } });

const RESULTS = () => ({
  content: pick(['ok', '']), success: chance(0.6), ...maybe({ error: () => ({ kind: 'stop' }), executionTime: () => 5, stop: () => true, workRegistration: () => ({ type: pick(['skill', 'document']), args: { a: 1 }, data: 'long' }) }, 0.4),
  ...maybe({ state: () => maybe({ type: () => 'blocked', phase: () => 'afterToolCall', reason: () => 'why' }) }),
});

const stream = { publishChunk: async () => {}, publishEvent: async () => {} };
const host = (messages: any, tools?: any) => ({ operation: { operationId: 'op', stepIndex: 1, agentId: 'agent' }, transports: { messages, stream, tools } });
const stored = ({ agentId: _a, groupId: _g, parentId: _p, threadId: _t, topicId: _o, ...fields }: any) => fields;

const tool = { id: 'c1', identifier: 'web', apiName: 'search', arguments: '{}' };

const streaksOf = async (input: any) => {
  const streaks: Record<string, number> = {};
  const run = async (tool: any, context: any) => {
    if (selectors.isTodoMutationCall(tool.identifier, tool.apiName)) streaks[tool.id] = context.todoCallStreak;
    return { attempts: 1, result: { content: 'x', success: true } };
  };
  const state = { messages: input.messages, stepCount: 1, origin: {}, status: 'running' };
  await callToolsBatch(host({ createToolMessage: async () => ({ id: 'row' }), findToolMessageIdByToolCallId: async () => undefined, query: async () => [] }, { run }))({ type: 'call_tools_batch', payload: { parentMessageId: 'p', toolsCalling: input.calls } }, state);
  return input.calls.map((c: any) => streaks[c.id] ?? null);
};
const activationsOf = (input: any) => (selectors.extractActivatedSkillsFromMessages(input.messages) ?? []);

const storedRow = async (input: any) => {
  let created: any;
  await createToolMessage({ host: host({ createToolMessage: async (value: any) => (created = value) }), parentMessageId: 'p', result: input.result, resultBlocked: input.refused, state: {}, tool: input.call });
  return stored(created);
};
const unlocked = (input: any) => {
  const newState = structuredClone(input.state);
  persistActivatedTools({ effectiveManifestMap: selectEffectiveToolManifestMap(input.state), newState, results: input.results.map(({ call: c, result }: any) => ({ data: result, isSuccess: result.success, toolCall: c, toolCallId: c.id })), stepCount: 7 });
  return { activated: newState.activatedStepTools ?? [], discovered: newState.discoveredAgentFiles ?? null };
};

(async () => {
  const todo = (id: string) => ({ id: `m${id}`, role: 'tool', tool_call_id: id, plugin: { id, identifier: 'lobe-agent', apiName: 'updateTodos' } });
  const own = [{ id: 'c1', identifier: 'lobe-agent', apiName: 'updateTodos', arguments: '{}', type: 'builtin' }];
  for (const between of [[], [{ role: 'user' }], [{ role: 'assistant' }], [todo('c1')], [{ role: 'user' }, todo('c1')]]) await record('streaks', { calls: own, messages: [todo('a'), todo('b'), ...between, todo('c')] }, streaksOf);
  const activation = (name: string, id?: string) => ({ role: 'tool', tool_call_id: 't', plugin: { identifier: 'lobe-skills', apiName: 'activateSkill' }, pluginState: { name, id } });
  for (const order of ['abc', 'abca', 'abcb', 'abcc', 'abcab']) for (const withID of [true, false]) await record('activations', { messages: [...order].map((name) => activation(name, withID ? `id-${name}` : undefined)) }, activationsOf);
  for (const empty of FALSY) {
    await record('streaks', { calls: [{ ...own[0], id: empty }], messages: [todo('a'), { ...todo('b'), tool_call_id: empty }, { ...todo('b'), tool_call_id: empty, plugin: { ...own[0], id: empty } }] }, streaksOf);
    await record('activations', { messages: [{ role: 'tool', tool_call_id: empty, plugin: { identifier: 'lobe-activator', apiName: 'activateTools' }, pluginState: { activatedTools: [{ identifier: 'web' }, { identifier: empty }] } }] }, activationsOf);
    await record('row', { call: tool, result: { content: 'x', success: true, workRegistration: empty }, refused: false }, storedRow);
    await record('unlock', { state: { operationToolSet: { manifestMap: {}, deferredManifestMap: { 'builtin-skills': empty } } }, results: [{ call: { ...tool, identifier: 'lobe-skill-store', apiName: 'importSkill' }, result: { success: true, state: {} } }] }, unlocked);
  }
  for (let i = 0; i < rounds * 10; i++) {
    const messages = history();
    await record('todos', { messages }, (input: any) => selectors.extractTodosFromMessages(input.messages) ?? null);
    await record('normalizeTodos', { value: todos() }, (input: any) => selectors.normalizeTodosState(input.value, now) ?? null);
    await record('activations', { messages: [...messages, ...some(3, () => flat())] }, activationsOf);
    const calls = IDS.slice(0, 1 + int(4)).map((id) => {
      const [identifier, apiName] = pick(CALLS.slice(0, 6));
      return { id, identifier, apiName, arguments: '{}', type: 'builtin' };
    });
    const change = (id: string) => ({ id, identifier: 'lobe-agent', apiName: 'updateTodos' });
    const tail = some(3, () => pick([flat(), { role: 'assistantGroup', children: [{ tools: some(4, () => (chance(0.85) ? change(pick([...IDS, 'old', ''])) : { id: 'x', identifier: 'web', apiName: 'y' })) }] }, { role: 'assistant' }, { role: 'tool', plugin: { identifier: 'lobe-agent', apiName: 'updateTodos' }, tool_call_id: pick([...IDS, 'old', 'older']) }]));
    await record('streaks', { calls, messages: [...messages.slice(0, 2), ...tail] }, streaksOf);

    if (i % 2 === 0) await record('discovery', { results: [discovering(), ...some(2, discovering)], blocked: chance(0.1), skillsTool: chance(0.5) }, (input: any) => {
      const seen = files.createAgentFileBatchSeen();
      return input.results.map((r: any) => files.applyAgentFileDiscovery(r, { blocked: input.blocked, seen, skillsToolAvailable: input.skillsTool }));
    });
    const unlocking = { operationToolSet: { manifestMap: { web: { w: 1 } }, ...maybe({ deferredManifestMap: () => maybe({ 'builtin-skills': () => ({ s: 1 }), mail: () => ({ m: 1 }) }, 0.8) }, 0.8) }, ...maybe({ activatedStepTools: () => some(2, () => ({ id: pick(['web', 'files']), manifest: { old: 1 } })), discoveredAgentFiles: reported }, 0.5) };
    const results = some(3, () => ({ call: { ...call(), ...maybe({ identifier: () => pick(['builtin-skill-store', 'lobe-skill-store', 'lobe-activator']), apiName: () => pick(['importSkill', 'importFromMarket', 'search', 'activateTools']) }, 0.5) }, result: { success: chance(0.8), state: { ...maybe({ agentFileDiscovery: reported }), ...maybe({ activatedTools: () => some(3, () => ({ identifier: pick(['web', 'files', 'mail']) })), activatedSkills: () => some(1, skill) }) } } }));
    await record('unlock', { state: unlocking, results }, unlocked);

    await record('row', { call: tool, result: RESULTS(), refused: chance(0.2) }, storedRow);
    await record('event', RESULTS(), redactResultForEvents);
    await record('refused', { call: tool, text: 'text', own: pick([undefined, { c1: 'own' }, { c2: 'other' }]), reply: { ...maybe({ content: () => pick(['said', '', null]), metadata: () => maybe({ isMultimodal: () => pick([true, true, false]) }, 0.4) }, 0.8) }, note: pick([undefined, 'note']) }, async (input: any) => {
      let created: any;
      let update: any;
      const { nextContext } = await resolveBlockedTools(host({ createToolMessage: async (value: any) => (created = value), findById: async () => input.reply, update: async (_: string, value: any) => (update = value) }))({ type: 'resolve_blocked_tools', payload: { blockedContent: input.text, blockedContentByCallId: input.own, blockedReason: 'why', parentMessageId: 'p', parentNote: input.note, toolsCalling: [input.call], unresolvedToolNames: true } }, { messages: [], stepCount: 1 });
      return { note: update.content ?? null, result: nextContext.payload.toolResults[0].data, row: stored(created) };
    });
  }
  await record('aborted', { id: 'c1', identifier: 'web', apiName: 'search' }, async (input: any) => {
    let created: any;
    await settleAbortedToolRows({ host: host({ createToolMessage: async (value: any) => (created = value) && { id: 'm' }, findToolMessageIdByToolCallId: async () => undefined }), parentMessageId: 'p', state: {}, toolsCalling: [input] });
    return stored(created);
  });
  process.exit(0);
})();
