/** Tool names and what the agent decides after a reply or a tool. */
const { FALSY, chance, int, load, maybe, pick, record, rounds, some } = require('./kit.cts');

const { ToolNameResolver, setToolNameMaxLength } = load('packages/context-engine/src/engine/tools/ToolNameResolver.ts');
const { parseToolNameMaxLength } = load('packages/const/src/plugin.ts');
const { findCurrentTurnPendingToolMessages } = load('packages/agent-runtime/src/agents/pendingToolMessages.ts');
const { GeneralChatAgent } = load('packages/agent-runtime/src/agents/GeneralChatAgent.ts');
const { resolveStepMaxTokens } = load('apps/server/src/modules/AgentRuntime/adapters/stepOutputCap.ts');
const names = new ToolNameResolver();

const LONG = 'a-tool-with-a-very-long-identifier-indeed';
const IDENTIFIERS = ['files', 'web', 'lobe-remote-device', 'lobe-activator', '中文 工具', 'dotted.name', LONG, 'Files'];
const APIS = ['read', 'write', 'read', 'search_everything_there_is_to_find', 'api.v1/get', '读取', 'activateTools', 'listOnlineDevices', 'delete', 'zip9a0'];
const TYPES = [undefined, 'builtin', 'default', 'mcp', 'my type', '', null];
const schema = () => pick([undefined, { type: 'object', required: [] }, { type: 'object', required: ['a'] }]);
const api = () => ({ name: pick(APIS), ...maybe({ parameters: schema }, 0.6), ...maybe({ humanIntervention: () => pick(['never', 'required', 'always']) }, 0.4) });
const manifest = () => ({ api: some(4, api), ...maybe({ type: () => pick(TYPES) }, 0.6) });
const manifests = () => Object.fromEntries(some(6, () => [pick(IDENTIFIERS), manifest()]));
const listed = (map: any): string[] => Object.entries(map).flatMap(([id, m]: any) => m.api.map((a: any) => names.generate(id, a.name, m.type)));
const garble = (name: string) =>
  pick([
    () => name, () => name, () => name, () => name.replace('____', pick(['~~__', '__', '.', '', '____x____', ' ____'])), () => name.toUpperCase(), () => name.split('____').at(-1)!, () => `${name}____mcp`, () => name.replace('f', 'İ').replace('k', 'K'),
    () => `gone____${name.split('____')[1]}`, () => `${name.split('____')[0]}____gone`, () => `${name.split('____')[0]}____`, () => `____${name.split('____')[1]}`, () => 'oops', () => '', () => '____', () => 'MD5HASH_000000000000____read', () => `lobe-remote-device____${pick(APIS)}`, () => '中文', () => '-_-',
  ])();
const ARGS = ['{}', '{"a":1}', '', ' ', undefined, '{"a":', '{"command":"rm -rf /"}'];
const sent = (map: any) => ({ id: pick(['c1', 'c2', 'c3', 'c4']), type: 'function', function: { name: garble(pick([...listed(map), 'files____read'])), ...maybe({ arguments: () => pick(ARGS) }, 0.95) }, ...maybe({ thoughtSignature: () => 'sig' }, 0.2) });
const offered = (map: any) => pick([() => undefined, () => listed(map), () => listed(map).filter(() => chance(0.6)), () => [...listed(map).filter(() => chance(0.5)), 'extra____tool', 'lobe-activator____activateTools'], () => []])();

const at = (maxLength: number | undefined, run: () => unknown) => {
  setToolNameMaxLength(maxLength);
  return run();
};
const decide = async (input: any) => {
  const { config, context, state, maxLength } = input;
  setToolNameMaxLength(maxLength);
  return new GeneralChatAgent({ agentConfig: {}, operationId: 'op', ...config }).runner(context, state);
};
const execution = () => pick([undefined, { kind: 'device', deviceId: 'd1' }, { kind: 'device-wakeable', deviceId: 'd2' }, { kind: 'device-unrouted', reason: 'bound-device-offline' }, { kind: 'device-unrouted', reason: 'other' }, { kind: 'sandbox' }]);

// Rows that wait for an approval, flat or folded.
const status = () => pick(['pending', 'pending', 'approved', undefined]);
const intervention = (batch: string) => ({ status: status(), ...(batch && { batchId: chance(0.95) ? batch : pick(['b2', '', 5]), operationId: chance(0.95) ? 'op' : pick(['op2', '']) }) });
const history = () => {
  const messages: any[] = [{ id: 'u', role: 'user' }];
  for (let turn = 0; turn < 1 + int(3); turn++) {
    const [id, batch] = [`a${turn}`, pick(['', 'b1'])];
    const calls = some(3, () => ({ id: `t${int(20)}`, identifier: 'files', apiName: pick(APIS), arguments: '{}' }));
    if (chance(0.5)) {
      const fields = pick([{ tools: calls }, { tool_calls: calls }, {}]);
      messages.push({ id, role: 'assistant', ...fields });
      for (const call of calls) messages.push({ ...maybe({ id: () => `m${call.id}`, plugin: () => call, tool_call_id: () => pick([call.id, call.id, call.id, 'moved']) }, 0.95), parentId: chance(0.93) ? id : pick(['other', undefined, '']), pluginIntervention: intervention(batch), role: 'tool' });
    } else {
      const tools = calls.map((call) => ({ ...call, intervention: intervention(batch), result: { content: 'x' }, ...maybe({ result_msg_id: () => `m${call.id}` }, 0.95) }));
      messages.push({ id, role: pick(['assistantGroup', 'supervisor']), children: [{ id: 'c' }, { id: 'd', tools }, { tools: [] }] });
    }
    if (chance(0.2)) messages.push({ role: 'assistant', id: 'end', content: 'done' });
  }
  return messages;
};

(async () => {
  for (const raw of ['', undefined, '0', '64', ' 20', '-1', '+7', '12abc', 'abc', '1.9', '\u00a030', '- 5']) await record('nameLength', { raw }, (input: any) => parseToolNameMaxLength(input.raw) ?? 64);
  for (const identifier of IDENTIFIERS)
    for (const maxLength of [0, 30, 64]) {
      const [apiName, type] = [pick(APIS), pick(TYPES)];
      await record('generate', { identifier, apiName, type, maxLength }, (input: any) => at(maxLength, () => names.generate(input.identifier, input.apiName, input.type)));
    }
  for (const total of [29, 30, 31]) await record('generate', { identifier: 'i'.repeat(10), apiName: 'n'.repeat(total - 14), maxLength: 30 }, (input: any) => at(30, () => names.generate(input.identifier, input.apiName)));
  for (const maxLength of [0, 1, 2]) await record('generate', { identifier: 'web', apiName: 'read', maxLength }, (input: any) => at(input.maxLength, () => names.generate(input.identifier, input.apiName)));
  for (const [identifier, apiName] of [['i', 'n'], ['ii', 'n'], ['iii', 'n']]) for (let maxLength = 1; maxLength < 60; maxLength += 1) await record('generate', { identifier, apiName: apiName.repeat(30), maxLength }, (input: any) => at(input.maxLength, () => names.generate(input.identifier, input.apiName)));
  // Calls of tools that are not there, one kind at a time and together.
  const reasons = ['web____read', 'web____write', 'lobe-remote-device____listOnlineDevices', 'typo____read'];
  const map = { web: { api: [{ name: 'read' }, { name: 'write' }] }, files: { api: [{ name: 'read' }] } };
  for (let set = 1; set < 16; set++)
    for (const unresolvedToolFeedbackRounds of [0, 1, 2])
      for (const plan of set & 4 ? [{ execution: { kind: 'device', deviceId: 'd1' } }, { execution: { kind: 'device-wakeable', deviceId: 'd2' } }, { execution: { kind: 'device-unrouted', reason: 'bound-device-offline' } }, { execution: { kind: 'device-unrouted', reason: 'other' } }, { execution: { kind: 'sandbox' } }, {}] : [{}]) {
        const calls = reasons.filter((_, i) => set & (1 << i)).map((name, i) => ({ id: `c${i}`, type: 'function', function: { name, arguments: '{}' } }));
        const state = { messages: [], plan, unresolvedToolFeedbackRounds, operationToolSet: { manifestMap: map, tools: ['files____read', 'lobe-activator____activateTools'].map((name) => ({ function: { name } })) } };
        await record('reply', { config: {}, context: { phase: 'llm_result', payload: { hasToolsCalling: false, parentMessageId: 'p', result: { content: '', tool_calls: calls }, toolsCalling: [] } }, state, maxLength: 64 }, decide);
      }
  for (const name of ['____read', 'web____', 'web____read____x', 'web', 'web____gone', 'none____read']) {
    const tools = [{ function: { name: 'lobe-activator____activateTools' } }];
    const manifestMap = { 'web': { api: [{ name: 'read' }, { name: '' }] }, '': { api: [{ name: 'read' }] } };
    await record('reply', { config: {}, context: { phase: 'llm_result', payload: { hasToolsCalling: false, parentMessageId: 'p', result: { content: '', tool_calls: [{ id: 'c', type: 'function', function: { name, arguments: '{}' } }] }, toolsCalling: [] } }, state: { messages: [], plan: {}, operationToolSet: { manifestMap, tools } }, maxLength: 64 }, decide);
  }
  for (const reason of ['time_limit', 'step_limit', undefined]) for (const calls of [[], [{ id: 'c' }], [{ id: 'c', function: { name: '' } }], [{ id: 'c' }, { id: 'd', function: { name: 'x' } }]]) await record('reply', { config: {}, context: { phase: 'llm_result', payload: { hasToolsCalling: false, parentMessageId: 'p', result: { content: '', tool_calls: calls }, toolsCalling: [] } }, state: { forceFinish: true, forceFinishReason: reason, messages: [], plan: {}, operationToolSet: { manifestMap: {}, tools: [] } }, maxLength: 64 }, decide);
  for (const empty of FALSY) {
    const manifests = { web: { type: empty, api: [{ name: 'read' }] } };
    await record('resolve', { calls: [{ id: 'c', type: 'function', function: { name: 'web____read', arguments: '{}' } }, { id: 'd', type: 'function', function: { name: 'web_read', arguments: '{}' } }], manifests, maxLength: 64 }, (input: any) => at(64, () => names.resolve(input.calls, input.manifests)));
    const waiting = { id: 't', role: 'tool', parentId: 'a', tool_call_id: 'c', plugin: { id: 'c' }, pluginIntervention: { status: 'pending' } };
    for (const row of [{ id: empty }, { plugin: empty }, { plugin: { id: empty } }, { tool_call_id: empty }, { pluginIntervention: { status: 'pending', batchId: empty } }, { pluginIntervention: { status: 'pending', operationId: empty } }, { pluginIntervention: { status: 'pending', batchId: empty, operationId: empty } }]) {
      const messages = [{ id: 'a', role: 'assistant', tools: [{ id: 'c' }] }, { ...waiting, ...row }];
      await record('pendingRows', { messages }, (input: any) => findCurrentTurnPendingToolMessages(input.messages));
    }
  }
  for (const calls of [[{ id: 'c' }], [{ id: 'c' }, { id: 'd' }]]) await record('reply', { config: {}, context: { phase: 'llm_result', payload: { hasToolsCalling: false, parentMessageId: 'p', result: { content: '', tool_calls: calls }, toolsCalling: [] } }, state: { messages: [], plan: {}, operationToolSet: { manifestMap: {}, tools: [] } }, maxLength: 64 }, decide);
  for (const allowedToolNames of [['web____read'], ['files____read'], [], undefined]) {
    const calls = ['web', 'files'].map((identifier) => ({ id: identifier, identifier, apiName: 'read', arguments: '{}', type: 'builtin' }));
    await record('reply', { config: { allowedToolNames }, context: { phase: 'llm_result', payload: { hasToolsCalling: true, parentMessageId: 'p', result: { content: '', tool_calls: calls.map(({ id }) => ({ id, function: { name: `${id}____read`, arguments: '{}' } })) }, toolsCalling: calls } }, state: { messages: [], plan: {}, operationToolSet: { manifestMap: map, tools: [] } }, maxLength: 64 }, decide);
  }
  for (const row of [{ parentId: 'a' }, { parentId: 'b' }]) for (const calls of [{ tools: [{ id: 'c' }] }, { tool_calls: [{ id: 'c' }] }, {}]) await record('pendingRows', { messages: [{ id: 'a', role: 'assistant', ...calls }, { id: 't', role: 'tool', tool_call_id: 'c', plugin: { id: 'c' }, pluginIntervention: { status: 'pending' }, ...row }] }, (input: any) => findCurrentTurnPendingToolMessages(input.messages));
  // A group folds every step of a run.
  for (const steps of [['pending', 'pending'], ['pending', 'approved'], ['approved', 'pending'], ['pending', undefined]]) {
    const children = steps.map((status, i) => ({ id: `s${i}`, tools: status ? [{ id: `c${i}`, identifier: 'files', apiName: 'read', arguments: '{}', result_msg_id: `t${i}`, intervention: { status } }] : [] }));
    await record('pendingRows', { messages: [{ id: 'a', role: 'assistantGroup', children }] }, (input: any) => findCurrentTurnPendingToolMessages(input.messages));
  }
  // Names that differ in one letter or digit only.
  for (const extra of ['a', 'z', '0', '9', '-', 'é']) {
    const map = { files: { api: [{ name: 'read' }, { name: `read${extra}` }] } };
    for (const name of ['files_read', `files_read${extra}`]) await record('resolve', { calls: [{ id: 'c', type: 'function', function: { name, arguments: '{}' } }], manifests: map, maxLength: 64 }, (input: any) => at(64, () => names.resolve(input.calls, input.manifests)));
  }
  for (let i = 0; i < rounds * 5; i++) {
    const map = manifests();
    const maxLength = pick([64, 64, 64, 30, 0]);
    setToolNameMaxLength(maxLength);
    const list = offered(map);
    const calls = [sent(map), ...some(4, () => sent(map))];
    await record('resolve', { calls, manifests: map, offered: list, maxLength }, (input: any) => at(maxLength, () => names.resolve(input.calls, input.manifests, input.offered)));

    // The agent sees the calls as the executor resolved them.
    const resolved = chance(0.55) ? names.resolve(calls, map, list) : [];
    const [first] = resolved;
    const state = {
      messages: [], ...maybe({ forceFinish: () => true, forceFinishReason: () => pick(['time_limit', 'step_limit']) }, 0.12), ...maybe({ unresolvedToolFeedbackRounds: () => int(4) }, 0.5),
      ...maybe({ activatedStepTools: () => some(2, () => ({ id: pick(IDENTIFIERS) })) }, 0.4), plan: { execution: execution() }, principal: { policy: maybe({ userIntervention: () => ({ approvalMode: pick(['manual', 'auto-run', 'headless']), ...maybe({ unattended: () => true }, 0.2) }) }, 0.8) },
      operationToolSet: { enabledToolIds: [], manifestMap: map, tools: (list ?? []).map((name: string) => ({ function: { name } })) },
    };
    const payload = { hasToolsCalling: resolved.length > 0, parentMessageId: 'p', result: { content: '', tool_calls: chance(0.1) ? [] : calls }, toolsCalling: resolved, ...(first && maybe({ overBudgetToolCalls: () => [{ id: first.id, limit: pick([3, 20.5]), ...maybe({ kind: () => 'stale' }, 0.4), ...maybe({ conflict: () => ['a', 'b'] }, 0.2) }] }, 0.3)) };
    const allowedToolNames = pick([undefined, undefined, listed(map).filter(() => chance(0.5)), []]);
    await record('reply', { config: { allowedToolNames }, context: { phase: 'llm_result', payload }, state, maxLength }, decide);

    const messages = history();
    await record('pendingRows', { messages }, (input: any) => findCurrentTurnPendingToolMessages(input.messages));
  }
  // What one answer may write.
  for (let i = 0; i < rounds * 25; i++) {
    const card = () => ({ id: pick(['m', 'm', 'other']), providerId: pick(['p', 'p', 'q']), ...maybe({ deploymentName: () => 'm' }, 0.1), ...maybe({ contextWindowTokens: () => pick([0, null, 200_000, 383_999, 384_000, 1_000_000]), maxOutput: () => pick([0, null, 64_000, 64_001, 96_000, 96_001, 128_000]) }, 0.85) });
    await record('mostOutput', { model: 'm', provider: 'p', ...maybe({ cards: () => some(3, card) }, 0.97), ...maybe({ reasoningEffort: () => pick(['low', 'medium', 'high', 'xhigh', 'max', '']) }, 0.8), ...maybe({ requested: () => pick([0, 2048, null]) }, 0.1) }, resolveStepMaxTokens);
  }
  process.exit(0);
})();
