/** Limits, usage and the stored form of a finished or broken model reply. */
const { FALSY, chance, int, load, maybe, pick, record, rounds, some } = require('./kit.cts');

const { finalizeCallLlmTurn, persistInterruptedCallLlmResult } = load('packages/agent-runtime/src/executors/callLlmFinalizer.ts');
const { UsageCounter } = load('packages/agent-runtime/src/core/UsageCounter.ts');
const { isBlockedBeforeExecution, toolResultMetadata } = load('packages/agent-runtime/src/executors/toolPersistence.ts');
const { buildRepeatGuardAdditionalContext, resetToolCallRepeatGuardOnSteer, updateToolCallRepeatGuard } = load('packages/agent-runtime/src/utils/toolCallRepeatGuard.ts');
const { refreshRepeatGuardAfterCompaction, updateToolErrorStreaks, withRepeatedToolErrorNote } = load('packages/agent-runtime/src/utils/toolErrorStreak.ts');
console.error = () => {};

const NUMBERS = [0, 1, 7, 120, 0.1, 0.2, 3.3e-7, 1e9];
const FIELDS = ['inputCachedTokens', 'inputCacheMissTokens', 'inputWriteCacheTokens', 'inputWriteCacheTokens1h', 'inputTextTokens', 'inputImageTokens', 'inputAudioTokens', 'inputVideoTokens', 'inputCitationTokens', 'inputToolTokens', 'outputTextTokens', 'outputImageTokens', 'outputAudioTokens', 'outputReasoningTokens', 'acceptedPredictionTokens', 'rejectedPredictionTokens', 'totalInputTokens', 'totalOutputTokens', 'totalTokens', 'cost'];
const modelUsage = () => ({ ...Object.fromEntries(some(20, () => [pick(FIELDS), pick(NUMBERS)])), ...maybe({ totalInputTokens: () => int(999), totalTokens: () => int(999), cost: () => pick(NUMBERS), extra: () => 1 }, 0.6) });
const IDS = ['c0', 'c1', 'c2', 'c3', 'c4'];
const TOOLS = [['web', 'search'], ['web', 'open'], ['files', 'read'], ['none', 'x'], ['web', 'once']];
const ARGS = ['{"b":1,"a":2}', '{"a":2,"b":1}', '{"q":"x"}', '{}', ' oops ', 'oops', '', '{"é":1,"e":2,"E":3,"_":4,"-":5,"10":6,"9":7,"f":[{"b":1,"a":2}]}'];
const call = (id: string) => {
  const [identifier, apiName] = pick(TOOLS);
  return { id, identifier, apiName, arguments: pick(ARGS), type: 'builtin' };
};
const calls = (max: number) => some(max, () => 0).map((_, i) => call(IDS[i % 5]));
const sent = (list: any[]) => list.map((c) => ({ id: c.id, type: 'function', function: { name: chance(0.95) ? `${c.identifier}____${c.apiName}` : '', arguments: c.arguments }, ...maybe({ thoughtSignature: () => 's' }, 0.1) }));
const text = () => pick(['', 'answer', 'é\n"q"']);
const parts = () => some(2, () => pick([{ type: 'text', text: 'a' }, { type: 'image', image: 'u' }]));
const output = (toolsCalling: any[]) => ({
  answerSalvagedFromReasoning: chance(0.1), content: text(), contentParts: parts(), hasContentImages: chance(0.15), hasReasoningImages: chance(0.1), reasoningParts: parts(), thinkingContent: text(), grounding: pick([null, { citations: [] }]), imageList: chance(0.2) ? [{ id: 'i', url: 'u' }] : [],
  toolsCalling, toolCalls: sent(toolsCalling),
  ...maybe({ finishReason: () => pick(['stop', 'tool_calls', 'abort', '']) }, 0.8), ...maybe({ reasoning: () => maybe({ content: text, signature: () => 'sig' }, 0.7), usage: modelUsage }, 0.6), ...maybe({ executionSite: () => 'client', observationId: () => 'o', traceId: () => 't', speed: () => ({ tps: 12.5, ttft: 3 }), promptCache: () => ({ ttl: '5m' }), usageEstimated: () => true }, 0.3),
});

const MANIFESTS = { web: { api: [{ name: 'search', maxCallsPerOperation: 3 }, { name: 'open', maxCallsPerOperation: 0 }, { name: 'once', maxCallsPerOperation: 1 }] }, files: { api: [{ name: 'read' }, { name: 'write', maxCallsPerOperation: 2.5 }] } };
const host = (messages: Record<string, unknown>) => ({
  operation: { operationId: 'op', stepIndex: 1, agentId: 'agent' },
  transports: { messages, stream: { publishChunk: async () => {}, publishEvent: async () => {} } },
});
const finalize = async (input: any) => {
  let update: any;
  const { state, output, attempts, contextAccounting } = input;
  const { newState, nextContext } = await finalizeCallLlmTurn({
    assistantMessageId: 'a', attempts, contextAccounting, events: [], host: host({ update: async (_: string, value: any) => void (update = value) }), model: 'm', output, provider: 'p', state,
  });
  const { toolCallRepeatGuard: guard, usage, cost, messages } = newState;
  return { update, guard, message: messages.at(-1), usage, cost, refused: nextContext.payload.overBudgetToolCalls ?? [] };
};
const limits = async (input: any) => {
  const { guard, refused, message, update } = await finalize({ ...input, output: { ...output([]), content: 'kept', finishReason: input.finishReason, toolsCalling: input.calls, toolCalls: sent(input.calls) } });
  return { guard, refused, stop: update.metadata.finishType === 'tool_call_repeat_limit' ? message.content : null };
};
const stateOf = (guard: any, messages: any[]) => ({ messages, operationToolSet: { manifestMap: MANIFESTS }, toolCallRepeatGuard: guard });

/** One run whose tools answer the same or something new, flat or folded. */
const simulate = async (turns: number, settings: { calls: () => any[]; news: number; share: number; steady?: boolean; shown?: number; contentOf?: () => unknown }) => {
  let guard: any;
  const messages: any[] = [{ id: 'u', role: 'user', content: 'go' }];
  for (let turn = 0; turn < turns; turn++) {
    const input = { state: stateOf(guard, messages.slice(-(settings.shown ?? 5))), calls: settings.calls(), finishReason: chance(0.97) ? 'tool_calls' : 'abort' };
    const result = await limits(JSON.parse(JSON.stringify(input)));
    if (result.stop || result.refused.length > 0 || chance(settings.share)) await record('limits', input, limits);
    if (result.stop) return;
    guard = result.guard;
    const refused = new Set(result.refused.map((r: any) => r.id));
    const rows = input.calls.map((c, i) => {
      const id = `m${turn}-${i}`;
      if (settings.contentOf) return { row: id, call: c, content: settings.contentOf(), steady: true };
      if (settings.steady) return { row: id, call: c, content: 'same', images: { images: [{ url: 'img' }] }, steady: true };
      const images = chance(0.1) ? { images: [{ url: chance(settings.news) ? id : 'img' }, { url: 5 }, null] } : {};
      return { row: id, call: c, content: refused.has(c.id) ? 'refused' : chance(settings.news) ? id : pick(['same', 'same', 'same', '', { a: 1 }]), images };
    });
    if (chance(0.5)) messages.push({ id: `a${turn}`, role: 'assistant', tools: input.calls }, ...rows.map(({ row, call: c, content, images, steady }: any) => ({ role: 'tool', plugin: c, tool_call_id: c.id, content, pluginState: images, ...maybe({ id: () => row }, steady ? 1 : 0.95), ...maybe({ contentLength: () => 9 }, 0.1) })));
    else
      messages.push({ id: `a${turn}`, role: 'assistantGroup', children: [{ id: 'x' }, { id: 'y', tools: rows.map(({ row, call: c, content, images, steady }: any) => ({ ...c, ...maybe({ result: () => ({ content, ...maybe({ id: () => `r${row}`, contentLength: () => 4 }, 0.2), [pick(['state', 'pluginState'])]: images }) }, steady ? 1 : 0.95), ...maybe({ result_msg_id: () => row }, steady ? 1 : 0.9) })) }] });
  }
};

/** What the calls of one step came to: the guard after it, and what the model reads of each. */
const failures = (input: any) => ({
  guard: updateToolErrorStreaks(input.guard, input.results.map(({ call: tool, result }: any) => ({ outcome: result, tool }))) ?? null,
  noted: input.results.map(({ call: tool, result }: any) => withRepeatedToolErrorNote({ toolCallRepeatGuard: input.guard }, tool, result)),
});
/** One run whose tools keep failing, step after step. */
const failing = async (steps: number, settings: { calls: () => any[]; result: (call: any) => any; share: number }) => {
  let guard: any;
  for (let step = 0; step < steps; step++) {
    const asked = settings.calls();
    const input = { state: stateOf(guard, []), calls: asked, finishReason: 'tool_calls' };
    const result = await limits(JSON.parse(JSON.stringify(input)));
    if (result.stop || chance(settings.share)) await record('limits', input, limits);
    if (result.stop) return;
    const next = { guard: result.guard, results: asked.map((c) => ({ call: c, result: settings.result(c) })) };
    if (chance(settings.share)) await record('failures', next, failures);
    guard = JSON.parse(JSON.stringify(failures(next).guard));
  }
};

(async () => {
  // The same error over and over, whatever the arguments are.
  {
    let n = 0;
    const [fill, read] = [{ id: 'f', identifier: 'web', apiName: 'open' }, { id: 'r', identifier: 'files', apiName: 'read' }];
    const asks = (...tools: any[]) => () => tools.map((tool, i) => ({ ...tool, id: `${tool.id}${n++}-${i}`, arguments: `{"n":${n}}` }));
    const no = (message: string) => ({ content: message, error: { message }, success: false });
    const stale = () => no(`changed since version ${3000 + n}`);
    const ok = { content: 'fine', success: true };
    const every = (count: number, tools: any[], result: (call: any) => any) => failing(count, { calls: asks(...tools), result, share: 1 });
    await every(24, [fill], stale);
    await every(24, [fill, read], stale);
    await every(24, [fill, fill], stale);
    await every(24, [fill, read], (c) => (c.apiName === 'read' && n % 9 === 0 ? ok : stale()));
    await every(24, [fill, read], (c) => (c.apiName === 'read' ? ok : stale()));
    await every(24, [fill, fill], (c) => (c.id.endsWith('-0') ? ok : stale()));
    await every(12, [fill], () => (n % 5 === 0 ? ok : stale()));
    await every(12, [fill], () => no(n % 4 === 0 ? 'another' : 'the same'));
    // Which of the limits a run stops at.
    const stuck = { counts: {}, errorStreaks: { '["web","search"]': { count: 25, error: 'x', uninterrupted: 20 } } };
    const search = { id: 's', identifier: 'web', apiName: 'search', arguments: '{}' };
    for (const guard of [stuck, { ...stuck, apiCalls: { '["web","search"]': 3 }, overBudgetRounds: 2 }]) for (const asked of [[search], Array.from({ length: 20 }, () => search), Array.from({ length: 51 }, (_, i) => ({ ...search, arguments: `${i}` }))])
      for (const finishReason of ['tool_calls', 'abort']) await record('limits', { state: stateOf(guard, []), calls: asked, finishReason }, limits);
    // A step that also tries something else goes on.
    let step = 0;
    await failing(26, { calls: () => asks(...(++step === 21 ? [fill, read] : [fill]))(), result: stale, share: 1 });
    const texts = ['x', '', ' a\t b\n\n c\u00A0d\uFEFF ', '12 and 3.5 and ٣', 'é'.repeat(250), '😀'.repeat(120), `a${'😀'.repeat(120)}`, 'long '.repeat(60), `${'9'.repeat(300)}x`];
    for (const text of texts) for (const result of [no(text), { content: text, error: text, success: false }, { content: text, success: false }, { content: 'said', error: { message: text }, success: false }, { content: 'said', error: { type: text }, success: false }])
      await failing(4, { calls: asks(fill), result: () => result, share: 1 });
    for (const content of [null, undefined, 5, { a: [1, 22] }, ['x 7']]) for (const error of [undefined, null, 5, '', { message: 5 }, { message: '' }, []]) await failing(4, { calls: asks(fill), result: () => ({ content, error, success: false }), share: 1 });
    for (const guard of [undefined, { counts: {} }, { counts: { a: 1 }, pendingCallIds: ['x'] }, { counts: {}, errorStreaks: { '["web","open"]': { count: 2, error: 'x', uninterrupted: 2 } }, novelResults: 3 }])
      for (const results of [[], [ok], [no('x')], [no('x'), ok]]) await record('failures', { guard, results: results.map((result) => ({ call: { ...fill, arguments: '{}' }, result })) }, failures);
    for (let i = 0; i < rounds * 4; i++) {
      const errors = [no('one 1'), no('one 2'), no('two'), { content: 'one 3', success: false }];
      await failing(12, { calls: () => calls(3), result: () => (chance(0.15) ? ok : pick(errors.slice(0, chance(0.7) ? 2 : 4))), share: 0.2 });
    }
  }
  // Limits, run after run.
  for (let i = 0; i < rounds; i++) {
    const repeated = call('c0');
    const [a, b] = [call('c0'), { ...call('c0'), arguments: '{"other":1}' }];
    let odd = false;
    await simulate(24, { calls: () => [{ ...repeated, id: pick(IDS) }], news: 0.5, share: 0.01 });
    await simulate(70, { calls: () => [(odd = !odd) ? a : b], news: 0, share: 0.01, steady: chance(0.8) });
    await simulate(12, { calls: () => calls(3), news: 0.3, share: 0.08 });
    await simulate(9, { calls: () => [{ ...call('c0'), identifier: 'web', apiName: 'search', arguments: `{"q":${int(999)}}` }, ...calls(2)], news: 1, share: 0.03 });
  }
  // A label is not another command, a measurement that wobbles no other result, and one seen before none that is new.
  for (const values of [
    ['0.1625', '0.1712'], ['took 0.1625s', 'took 0.21s'], ['open', 'closed'], ['1.25.3', '1.2.3', 'v1.256', '10.50 and 3.14159.'], ['epoch 4/100', 'epoch 5/100'],
    [{ a: 1.234 }, { a: 1.199 }], ['.555', '1.', '1.5', '1.55', '0.05', '0.04'], [`${'9'.repeat(30)}.123`, `${'9'.repeat(400)}.123`], Array.from({ length: 24 }, (_, i) => `r${i}`),
  ])
    for (const [key, name] of [['command', 'description'], ['argv', 'reasoning'], ['code', 'description'], ['path', 'description']]) {
      let n = 0;
      let at = 0;
      await simulate(values.length > 6 ? 60 : 34, {
        calls: () => [{ id: `l${n}`, identifier: 'files', apiName: 'read', arguments: JSON.stringify(n++ % 2 ? { [key]: 'x', [name]: `step ${n}` } : { [name]: `step ${n}`, [key]: 'x' }) }],
        contentOf: () => values[at++ % values.length], news: 0, share: 0.15, shown: 9,
      });
    }
  for (const args of ['[{"command":1,"description":2}]', '{"command":', '"command"', 'null', '{"command":null,"description":"a","2":1,"1":2}', '{"argv":["x"],"reasoning":"b","description":"c","nested":{"description":"kept"}}'])
    await simulate(3, { calls: () => [{ id: 'z', identifier: 'files', apiName: 'read', arguments: args }], contentOf: () => 'x', news: 0, share: 1 });
  for (const size of [50, 51]) await record('limits', { state: stateOf(undefined, []), calls: Array.from({ length: size }, (_, i) => ({ id: `n${i}`, identifier: 'f', apiName: 'r', arguments: `${i}` })), finishReason: 'tool_calls' }, limits);
  for (const size of [19, 20]) for (const finishReason of ['stop', 'abort']) await record('limits', { state: stateOf(undefined, []), calls: Array.from({ length: size }, () => ({ id: 'n', identifier: 'f', apiName: 'r', arguments: '{}' })), finishReason }, limits);
  // A call over its budget next to one that keeps returning the same.
  const [spent, dull] = [{ id: 's', identifier: 'web', apiName: 'open', arguments: '{}' }, { id: 'd', identifier: 'files', apiName: 'read', arguments: '{}' }];
  for (const order of [[spent, dull], [dull, spent], [dull, { ...dull, id: 'e' }]]) await simulate(16, { calls: () => order, news: 0, share: 0.2, steady: true });
  // The same result counts while it is visible and nothing new came in.
  {
    const messages: any[] = [];
    let guard: any;
    for (let turn = 0; turn < 60; turn++) {
      const next = turn % 2 ? { ...dull, arguments: '{"n":1}' } : dull;
      const input = { state: stateOf(guard, messages), calls: [{ ...next, id: `d${turn}` }], finishReason: 'tool_calls' };
      const result = await limits(JSON.parse(JSON.stringify(input)));
      if (result.refused.length > 0) {
        for (const novelResults of [guard.novelResults, guard.novelResults + 1]) for (const shown of [messages, messages.slice(0, -1), []]) await record('limits', { ...input, state: stateOf({ ...guard, novelResults }, shown) }, limits);
        await record('limits', { ...input, calls: [{ id: 's', identifier: 'web', apiName: 'search', arguments: '{}' }, ...input.calls], state: stateOf({ ...guard, apiCalls: { '["web","search"]': 3 } }, messages) }, limits);
        for (const shown of [messages, []]) await record('limits', { ...input, state: stateOf({ ...result.guard, pendingCallIds: [] }, shown) }, limits);
        break;
      }
      guard = result.guard;
      messages.push({ id: `m${turn}`, role: 'tool', tool_call_id: `d${turn}`, plugin: next, content: 'same' });
    }
  }
  // What the history no longer shows does not count as seen.
  for (const shown of [1, 2, 3]) await simulate(30, { calls: () => [pick([dull, { ...dull, id: 'e', arguments: '{"n":1}' }])], news: 0, share: 0.1, steady: true, shown });
  for (const row of [{ role: 'tool' }, { role: 'assistant', tools: [{}] }, { role: 'assistant', tool_calls: [{}] }, { role: 'assistantGroup', children: [{ tools: [{}] }] }, { role: 'assistant' }]) await record('final', { state: { ...stateOf(undefined, [{ id: 'u', role: 'user' }, row]), origin: { sourceMessageId: 'u' } }, output: output([]) }, async (input: any) => ({ ...(await finalize(input)), message: undefined }));
  for (const stoppedByRepeatLimit of [true, false]) await record('limits', { state: stateOf({ counts: {}, stoppedByRepeatLimit }, []), calls: [dull], finishReason: 'tool_calls' }, limits);
  // Only a complete row of a call of the previous reply is a result.
  for (const row of [{}, { tool_call_id: 'd' }, { plugin: dull }, { tool_call_id: 'd', plugin: dull }]) await record('limits', { state: stateOf({ counts: {}, pendingCallIds: ['d'] }, [{ id: 'm', role: 'tool', content: 'x', ...row }]), calls: [dull], finishReason: 'tool_calls' }, limits);
  for (const role of ['assistantGroup', 'supervisor', 'assistant']) for (const tool of [{ id: 'd' }, { result: { content: 'x' } }, { ...dull, result: { content: 'x' } }]) await record('limits', { state: stateOf({ counts: {}, pendingCallIds: ['d'] }, [{ role, children: [{ tools: [tool] }] }]), calls: [dull], finishReason: 'tool_calls' }, limits);
  for (const [toolsCalling, toolCalls] of [[[], []], [[], sent([dull])], [[dull], sent([dull])], [[dull], []], [[dull, dull], []]]) await record('final', { state: { ...stateOf(undefined, [{ id: 'u', role: 'user' }, { role: 'tool' }]), origin: { sourceMessageId: 'u' } }, output: { ...output([]), toolsCalling, toolCalls } }, async (input: any) => ({ ...(await finalize(input)), message: undefined }));
  // Values that are there but count as missing.
  for (const empty of FALSY) {
    const pendingCallIds = ['d', empty];
    for (const row of [{ tool_call_id: empty, plugin: dull }, { tool_call_id: 'd', plugin: empty }, { id: empty, tool_call_id: 'd', plugin: dull }]) await record('limits', { state: stateOf({ counts: {}, pendingCallIds }, [{ id: 'm', role: 'tool', content: 'x', ...row }]), calls: [dull], finishReason: 'tool_calls' }, limits);
    for (const tool of [{ ...dull, id: empty, result: { content: 'x' } }, { ...dull, result: empty }, { ...dull, result: { id: empty, content: 'x' }, result_msg_id: empty }]) await record('limits', { state: stateOf({ counts: {}, pendingCallIds }, [{ role: 'assistantGroup', children: [{ tools: [tool] }] }]), calls: [dull], finishReason: 'tool_calls' }, limits);
    const kept: any = await limits({ state: stateOf({ counts: {}, pendingCallIds: ['d'] }, [{ id: 'm', role: 'tool', content: 'x', tool_call_id: 'd', plugin: dull }]), calls: [dull], finishReason: 'tool_calls' });
    const staleResults = Object.fromEntries(Object.entries(kept.guard.staleResults).map(([key, entry]: any) => [key, { ...entry, resultKey: empty, stale: 30 }]));
    await record('limits', { state: stateOf({ ...kept.guard, pendingCallIds: [], staleResults }, [{ id: empty, role: 'tool', content: 'x', tool_call_id: 'z', plugin: dull }]), calls: [dull], finishReason: 'tool_calls' }, limits);
  }
  const guard = { counts: {}, apiCalls: { '["web","search"]': 3 }, overBudgetRounds: 2 };
  for (const finishReason of ['tool_calls', 'abort']) for (const rounds of [1, 2]) await record('limits', { state: stateOf({ ...guard, overBudgetRounds: rounds }, []), calls: [{ id: 'c', identifier: 'web', apiName: 'search', arguments: '{}' }], finishReason }, limits);
  // The order localeCompare gives the keys of the arguments.
  const letters = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
  const keys = () => Array.from({ length: 14 }, () => some(3, () => pick(letters)).join(''));
  const keysOf = (names: string[]) => record('signature', { id: 'c', identifier: 'web', apiName: 'x', arguments: JSON.stringify(Object.fromEntries(names.map((k, n) => [k, n]))) }, (input: any) => Object.keys(updateToolCallRepeatGuard(undefined, [input]).counts)[0]);
  for (const names of [['é', 'e', 'f', 'É', 'E'], ['ä', 'z', 'a', 'ö', 'o'], ['ß', 'ss', 's', 'st'], ['中', '文', 'a', '件'], ['я', 'а', 'Я', 'б', 'z'], ['ñ', 'n', 'o', 'Ñ'], ['😀', 'a', '1', '_'], ['か', 'カ', 'が', 'ア'], ['한', '가', 'a']]) await keysOf(names);
  for (let i = 0; i < rounds * 4; i++) await record('signature', { id: 'c', identifier: 'web', apiName: 'x', arguments: JSON.stringify(Object.fromEntries((i === 0 ? letters : keys()).map((k: string, n: number) => [k, n]))) }, (input: any) => Object.keys(updateToolCallRepeatGuard(undefined, [input]).counts)[0]);
  for (const guard of [
    undefined,
    { counts: { a: 1 } },
    { counts: { a: 1 }, stoppedByRepeatLimit: true },
    { counts: { a: 1 }, stoppedByRepeatLimit: true, stopTrigger: 'noop_loop', stoppedTool: 'lobe-activator/activateTools', stoppedReason: 'Stopped after activateTools repeated a no-op (already_active) 6 times in a row with no new progress.' },
    { counts: {}, stoppedByRepeatLimit: false, stopTrigger: 'exact_repeat' },
  ])
    await record('resetLimits', { guard }, (input: any) => resetToolCallRepeatGuardOnSteer(input.guard));

  // Cross-turn soft guidance, no-op streaks, varied errors, GUI bucketing, and compaction memory.
  {
    const guidanceKinds = [
      undefined,
      { counts: {} },
      { counts: {}, pendingGuidance: { kind: 'stale_result', message: '[Loop guard] read repeated', toolName: 'read' } },
      { counts: {}, pendingGuidance: { kind: 'error_streak', message: '[Repeated failure] write failed', toolName: 'write' } },
      { counts: {}, pendingGuidance: { kind: 'noop_loop', message: '[Repeated no-op] activateTools', toolName: 'activateTools' } },
      { counts: {}, pendingGuidance: { kind: 'compaction_memory', message: '[Loop guard — post-compaction reminder]', toolName: 'write,activateTools' } },
    ];
    for (const guard of guidanceKinds) await record('repeatContext', { guard }, (input: any) => buildRepeatGuardAdditionalContext(input.guard));

    const compactionGuards = [
      undefined,
      { counts: {} },
      { counts: {}, errorStreaks: { '["files","write"]': { anyCount: 1, anyUninterrupted: 1, count: 1, error: 'boom', uninterrupted: 1 } }, recentSuccessHashes: { sig1: ['h1'] } },
      { counts: {}, errorStreaks: { '["files","write"]': { anyCount: 3, anyUninterrupted: 3, count: 1, error: 'err C', uninterrupted: 1 } }, noopStreaks: { '["lobe-activator","activateTools"]': { count: 2, reason: 'already_active', uninterrupted: 2 } }, recentSuccessHashes: { sig1: ['h1'] } },
      { counts: {}, errorStreaks: { '["web","open"]': { count: 2, error: 'timeout', uninterrupted: 2 } } },
    ];
    for (const guard of compactionGuards) await record('afterCompaction', { guard }, (input: any) => refreshRepeatGuardAfterCompaction(input.guard));

    const activate = { id: 'act', identifier: 'lobe-activator', apiName: 'activateTools' };
    const artboard = { id: 'art', identifier: 'lobe-artboard', apiName: 'updateArtboard' };
    const readTool = { id: 'rd', identifier: 'files', apiName: 'read' };
    let seq = 0;
    const makeAsk = (...tools: any[]) => () => tools.map((tool, i) => ({ ...tool, id: `${tool.id}${seq++}-${i}`, arguments: JSON.stringify({ n: seq }) }));
    await failing(8, { calls: makeAsk(activate), result: () => ({ content: 'Already active: foo', state: { activatedTools: [], alreadyActive: ['foo'] }, success: true }), share: 1 });
    await failing(8, { calls: makeAsk(activate), result: () => ({ content: 'Not available: bar', state: { activatedTools: [], notAvailable: ['bar'] }, success: true }), share: 1 });
    await failing(8, { calls: makeAsk(activate), result: () => ({ content: 'Already active: foo', success: true }), share: 1 });
    await failing(8, { calls: makeAsk(activate), result: () => ({ content: 'Not found: baz', success: true }), share: 1 });
    await failing(4, { calls: makeAsk(activate), result: () => ({ content: 'Successfully activated: foo\nAlready active: bar', state: { activatedTools: ['foo'], alreadyActive: ['bar'] }, success: true }), share: 1 });
    await failing(8, { calls: makeAsk(artboard), result: () => ({ content: 'Artboard updated.\nChanged: nothing.  ', success: true }), share: 1 });

    const writeTool = { id: 'wr', identifier: 'files', apiName: 'write' };
    let turnNo = 0;
    await failing(23, {
      calls: () => (turnNo++ % 2 === 0 ? [{ ...writeTool, id: `w${turnNo}`, arguments: `{"n":${turnNo}}` }] : [{ ...readTool, id: `r${turnNo}`, arguments: '{"path":"same.ts"}' }]),
      result: (c) => (c.apiName === 'read' ? { content: 'unchanged body', success: true } : { content: `err ${turnNo}`, error: { code: 'E_FAIL' }, success: false }),
      share: 0.5,
    });
    let vStep = 0;
    await failing(22, {
      calls: makeAsk(writeTool),
      result: () => ({ content: `error variant ${vStep % 3} at 2026-04-15T10:20:30Z id 550e8400-e29b-41d4-a716-44665544000${vStep++ % 9}`, error: { type: 'PluginServerError' }, success: false }),
      share: 0.5,
    });

    const guiClick = (x: number, y: number, thought: string) => ({ id: `g${seq++}`, identifier: 'desktop', apiName: 'click', arguments: JSON.stringify({ x, y, thought }) });
    let gTurn = 0;
    await simulate(12, { calls: () => [guiClick(512 + (gTurn % 5), 300 + (gTurn++ % 4), `try ${gTurn}`)], contentOf: () => 'same screen', news: 0, share: 1, shown: 12 });
    const guiScroll = (dy: number) => ({ id: `s${seq++}`, identifier: 'desktop', apiName: 'scroll', arguments: JSON.stringify({ deltaY: dy, coordinate: [100 + (seq % 3), 200], rationale: `r${seq}` }) });
    let sTurn = 0;
    await simulate(10, { calls: () => [guiScroll(sTurn++ % 2 === 0 ? 12 : -12)], contentOf: () => 'same scroll', news: 0, share: 1, shown: 10 });
    await simulate(12, { calls: () => [{ id: `p${seq++}`, identifier: 'ci', apiName: 'status', arguments: '{}' }], contentOf: () => '{"status":"running","progress":"50%"}', news: 0, share: 1, shown: 12 });

    // 5. Companion reread with a stuck error or no-op tool: stops when visible, allowed after compaction removes the read row.
    const rereadCall = { id: 'rr0', identifier: 'files', apiName: 'read', arguments: '{"path":"spec.md"}' };
    const seeded: any = await limits({
      state: stateOf({ counts: {}, pendingCallIds: ['rr0'] }, [{ id: 'm-spec', role: 'tool', tool_call_id: 'rr0', plugin: rereadCall, content: 'spec body' }]),
      calls: [rereadCall],
      finishReason: 'tool_calls',
    });
    const staleEntryKey = Object.keys(seeded.guard.staleResults)[0];
    const companionStale = { [staleEntryKey]: { ...seeded.guard.staleResults[staleEntryKey], stale: 2 } };
    const visibleMsg = [{ id: 'm-spec', role: 'tool', tool_call_id: 'rr0', plugin: rereadCall, content: 'spec body' }];
    const errCompanionGuard = {
      counts: {},
      errorStreaks: { '["files","write"]': { anyCount: 20, anyUninterrupted: 20, count: 20, error: 'boom', uninterrupted: 20 } },
      novelResults: seeded.guard.novelResults,
      staleResults: companionStale,
    };
    const noopCompanionGuard = {
      counts: {},
      noopStreaks: { '["lobe-activator","activateTools"]': { count: 6, reason: 'already_active', uninterrupted: 6 } },
      novelResults: seeded.guard.novelResults,
      staleResults: companionStale,
    };
    for (const msgs of [visibleMsg, []]) {
      await record('limits', { state: stateOf(errCompanionGuard, msgs), calls: [{ ...writeTool, id: 'w-stuck', arguments: '{"n":99}' }, { ...rereadCall, id: 'rr1' }], finishReason: 'tool_calls' }, limits);
      await record('limits', { state: stateOf(noopCompanionGuard, msgs), calls: [{ ...activate, id: 'a-stuck', arguments: '{"n":99}' }, { ...rereadCall, id: 'rr2' }], finishReason: 'tool_calls' }, limits);
    }

    // 6. Cross-compaction thrashing: 1st/2nd reread silent, 3rd/4th soft guidance (surviving novel sibling), 5th hard stop.
    {
      const skillCall = (n: number) => ({ id: `sk-${n}`, identifier: 'builtin-skills', apiName: 'activateSkill', arguments: '{"name":"video-maker"}' });
      let g: any;
      let msgs: any[] = [];
      let mSeq = 0;
      const runTurn = async (turnCalls: any[], outFn: (c: any) => any) => {
        let res: any;
        await record('limits', { state: stateOf(g, msgs), calls: turnCalls, finishReason: 'tool_calls' }, async (input: any) => (res = await limits(input)));
        g = res.guard;
        if (res.stop) return true;
        const stepOutcomes: any[] = [];
        for (const c of turnCalls) {
          const out = outFn(c);
          stepOutcomes.push({ call: c, result: out });
          msgs.push({ id: `cm-${++mSeq}`, role: 'tool', tool_call_id: c.id, plugin: c, content: out.content });
        }
        let fRes: any;
        await record('failures', { guard: g, results: stepOutcomes }, (input: any) => (fRes = failures(input)));
        g = fRes.guard;
        return false;
      };
      await runTurn([skillCall(0)], () => ({ content: '# SOP', success: true }));
      await runTurn([{ id: 'init-r', identifier: 'files', apiName: 'read', arguments: '{"path":"a.js"}' }], () => ({ content: 'init', success: true }));
      for (let epoch = 1; epoch <= 5; epoch++) {
        msgs = [];
        await record('afterCompaction', { guard: g }, (input: any) => (g = refreshRepeatGuardAfterCompaction(input.guard)));
        const stopped = await runTurn(
          [skillCall(epoch), { id: `sr-${epoch}`, identifier: 'files', apiName: 'read', arguments: JSON.stringify({ path: `f${epoch}.js` }) }],
          (c) => ({ content: c.apiName === 'activateSkill' ? '# SOP' : `body ${epoch}`, success: true }),
        );
        if (stopped) break;
        await runTurn([{ id: `fu-${epoch}`, identifier: 'files', apiName: 'run', arguments: JSON.stringify({ n: epoch }) }], () => ({ content: `ok ${epoch}`, success: true }));
      }
    }

    // 7. Desktop argv coordinate jitter + volatile JSON telemetry normalization + interleaved diagnostic probes.
    {
      let g: any;
      const msgs: any[] = [];
      let mSeq = 0;
      for (let turn = 1; turn <= 12; turn++) {
        const argv = ['invoke', 'input.clickPoint', String(128 + (turn % 8)), String(982 + (turn % 4)), '--target', 'window:68916', '--button', 'right'];
        const cu = { id: `cu-${turn}`, identifier: 'lobe-computer-use', apiName: 'runCommand', arguments: JSON.stringify({ argv, reasoning: `r${turn}` }) };
        let res: any;
        await record('limits', { state: stateOf(g, msgs), calls: [cu], finishReason: 'tool_calls' }, async (input: any) => (res = await limits(input)));
        g = res.guard;
        if (res.stop) break;
        const out = JSON.stringify({
          argv,
          exitCode: 0,
          output: { command_id: 'input.clickPoint', result: { requested_point: { x: 128 + (turn % 8), y: 982 + (turn % 4) }, screen_point: { x: 128 + (turn % 8), y: 982 + (turn % 4) }, window: { state: { is_focused: false, stack_index: 4 + (turn % 2) } } }, run_id: `00000000-0000-4000-8000-${String(turn).padStart(12, '0')}`, status: 'completed' },
        });
        msgs.push({ id: `cum-${++mSeq}`, role: 'tool', tool_call_id: cu.id, plugin: cu, content: out });
        let fRes: any;
        await record('failures', { guard: g, results: [{ call: cu, result: { content: out, success: true } }] }, (input: any) => (fRes = failures(input)));
        g = fRes.guard;
        const probe = { id: `pr-${turn}`, identifier: 'lobe-local-system', apiName: 'runCommand', arguments: JSON.stringify({ command: `probe ${turn}` }) };
        let pRes: any;
        await record('limits', { state: stateOf(g, msgs), calls: [probe], finishReason: 'tool_calls' }, async (input: any) => (pRes = await limits(input)));
        g = pRes.guard;
        msgs.push({ id: `prm-${++mSeq}`, role: 'tool', tool_call_id: probe.id, plugin: probe, content: `probe out ${turn}` });
      }
      // Flag forms (--x/--y and --x=...) and scroll delta sign preservation in argv.
      for (const argv of [
        ['invoke', 'display.captureRegion', '--x', '124', '--y', '972'],
        ['invoke', 'display.captureRegion', '--x=130', '--y=970'],
        ['invoke', 'input.scroll', '0', '12'],
        ['invoke', 'input.scroll', '0', '-12'],
      ]) {
        const c = { id: `af-${++mSeq}`, identifier: 'lobe-computer-use', apiName: 'runCommand', arguments: JSON.stringify({ argv }) };
        await record('limits', { state: stateOf(undefined, []), calls: [c], finishReason: 'tool_calls' }, limits);
      }
      // Novel screenshot image resets GUI sameCount on prior absolute clicks.
      let imgG: any;
      const imgMsgs: any[] = [];
      for (let turn = 1; turn <= 4; turn++) {
        const clk = { id: `ic-${turn}`, identifier: 'browser', apiName: 'click', arguments: '{"x":500,"y":700}' };
        let r1: any;
        await record('limits', { state: stateOf(imgG, imgMsgs), calls: [clk], finishReason: 'tool_calls' }, async (input: any) => (r1 = await limits(input)));
        imgG = r1.guard;
        imgMsgs.push({ id: `icm-${turn}`, role: 'tool', tool_call_id: clk.id, plugin: clk, content: 'clicked' });
        if (turn === 3) {
          const shot = { id: `is-${turn}`, identifier: 'browser', apiName: 'screenshot', arguments: '{}' };
          let r2: any;
          await record('limits', { state: stateOf(imgG, imgMsgs), calls: [shot], finishReason: 'tool_calls' }, async (input: any) => (r2 = await limits(input)));
          imgG = r2.guard;
          imgMsgs.push({ id: `ism-${turn}`, role: 'tool', tool_call_id: shot.id, plugin: shot, content: 'frame', pluginState: { images: [{ url: 'img-new' }] } });
        }
      }
    }

    // 8. Optimistic-lock revision on write payload vs read call.
    {
      let g: any;
      const msgs: any[] = [];
      for (let turn = 1; turn <= 10; turn++) {
        const upd = { id: `opt-${turn}`, identifier: 'builtin-artboard', apiName: 'updateArtboard', arguments: JSON.stringify({ id: 'art_1', ops: [{ id: 'b1', patch: { source: { kind: 'file', path: 'pages/a.html' } }, type: 'updateBoard' }], revision: 5 + turn }) };
        let res: any;
        await record('limits', { state: stateOf(g, msgs), calls: [upd], finishReason: 'tool_calls' }, async (input: any) => (res = await limits(input)));
        g = res.guard;
        if (res.stop) break;
        const out = `Updated artboard art_1 · revision ${6 + turn} · 1 groups · 1 boards. Changed: b1.`;
        msgs.push({ id: `optm-${turn}`, role: 'tool', tool_call_id: upd.id, plugin: upd, content: out });
      }
      // Read call keeps revision distinct.
      let rg: any;
      const rMsgs: any[] = [];
      for (let rev = 1; rev <= 3; rev++) {
        const rd = { id: `rr-${rev}`, identifier: 'docs', apiName: 'readRevision', arguments: JSON.stringify({ id: 'd1', revision: rev }) };
        let res: any;
        await record('limits', { state: stateOf(rg, rMsgs), calls: [rd], finishReason: 'tool_calls' }, async (input: any) => (res = await limits(input)));
        rg = res.guard;
        rMsgs.push({ id: `rrm-${rev}`, role: 'tool', tool_call_id: rd.id, plugin: rd, content: `same body` });
      }
    }
  }

  for (let i = 0; i < rounds * 5; i++) {
    let usage: any;
    let cost: any;
    for (let n = 0; n < int(3); n++) ({ usage, cost } = UsageCounter.accumulateLLM({ usage, cost, provider: 'p', model: pick(['m', 'n']), modelUsage: modelUsage() }));
    if (chance(0.4)) ({ usage, cost } = UsageCounter.accumulateTool({ usage, cost, toolName: 'web/search', executionTime: 5, success: false, toolCost: pick([0, 0.5]) }));
    if (cost) cost.calculatedAt = 'before';

    const list = chance(0.5) ? [] : calls(3);
    const messages = some(5, () => pick([{ id: 'u', role: 'user' }, { id: 'u', role: 'user' }, { id: 'x', role: 'assistant' }, { role: 'tool' }, { role: 'tool' }, { role: 'assistant', tools: [{}] }, { role: 'assistant', tools: [], tool_calls: [{}] }, { role: 'assistantGroup', children: [{ id: 'y' }, { tools: [{}] }] }, { role: 'supervisor', children: [{ children: [{ tool_calls: [] }] }] }]));
    const state = { ...stateOf(undefined, messages), usage, cost, origin: maybe({ sourceMessageId: () => pick(['u', 'u', 'gone']) }, 0.9) };
    const contextAccounting = pick([undefined, { total: 5 }]);
    await record('final', { state, output: output(list), attempts: pick([undefined, 1, 3]), contextAccounting }, async (input: any) => ({ ...(await finalize(input)), message: undefined }));
    if (i % 10 === 0) await record('final', { state: stateOf({ counts: {}, apiCalls: { '["web","search"]': 3 }, overBudgetRounds: 2 }, []), output: output([{ id: 'c', identifier: 'web', apiName: 'search', arguments: '{}' }]) }, async (input: any) => ({ ...(await finalize(input)), message: undefined }));
    await record('interrupted', { output: output(calls(1)), contextAccounting }, async (input: any) => {
      let update: any = null;
      await persistInterruptedCallLlmResult({ ...input, assistantMessageId: 'a', host: host({ update: async (_: string, value: any) => void (update = value) }) });
      return update;
    });
    await record('toolUsage', { usage, cost, toolName: pick(['web/search', 'files/read']), executionTime: pick(NUMBERS), success: chance(0.5), toolCost: pick([0, 0.25, 0.1]) }, (input: any) => UsageCounter.accumulateTool(input));
    await record('compressionUsage', { usage, durationMs: pick([0, 5, 1200.5]) }, (input: any) => UsageCounter.accumulateCompression(UsageCounter.accumulateCompression(input.usage, input.durationMs), 7));
    const result = { content: 'x', success: chance(0.5), ...maybe({ executionTime: () => pick([0, 12, null]), stop: () => pick([true, false]), workRegistration: () => ({ type: 'skill' }), state: () => maybe({ type: () => 'blocked', phase: () => pick(['afterToolCall', 'beforeToolCall']) }, 0.8) }) };
    await record('resultMetadata', result, (input: any) => ({ blocked: isBlockedBeforeExecution(input) === true, metadata: toolResultMetadata(input) }));
  }
  process.exit(0);
})();
