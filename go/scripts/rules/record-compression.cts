/** Token estimates, when history is compressed, how it is cut, and what the summary is made from. */
const { FALSY, NOW, chance, int, load, maybe, pick, record, rounds, some } = require('./kit.cts');

const budget = load('packages/agent-runtime/src/agents/compressionBudget.ts');
const { callLlm } = load('packages/agent-runtime/src/executors/callLlm.ts');
const { compressContext } = load('packages/agent-runtime/src/executors/compressContext.ts');
const { collectCompressionResources } = load('packages/context-engine/src/utils/compressionResources.ts');
const { planAttachmentPreviews } = load('packages/context-engine/src/tokenAccounting/attachmentBudget.ts');
const { findCompressionCutIndex } = load('packages/agent-runtime/src/utils/compressionCutPoint.ts');
const { countContextTokens } = load('packages/context-engine/src/tokenAccounting/index.ts');
const { countRequestPayloadTokens } = load('packages/context-engine/src/tokenAccounting/requestPayload.ts');
const { chainCompressContext } = load('packages/prompts/src/chains/compressContext.ts');
const { filesPrompts } = load('packages/prompts/src/prompts/files/index.ts');
const { compressContextPrefixInstruction } = load('packages/prompts/src/prompts/compressContext/index.ts');
const { USD_TO_CNY } = load('packages/const/src/currency.ts');
const { getTextInputUnitRate } = load('packages/utils/src/pricing.ts');

const words = (tokens: number) => 'word '.repeat(tokens);
const line = () => pick(['Fix the  \n build', 'Привет, мир', '你好，世界 {"a":1}', 'x'.repeat(59) + '😀😀', '\uffff'.repeat(3) + 'x'.repeat(60), 'x'.repeat(58) + ' 😀 tail', '', ' ', '$& {{content}} $1']);
const body = () => (chance(0.4) ? line() : words(pick([20, 80, 200, 400])));
const usage = () => maybe({ usage: () => ({ totalOutputTokens: pick([0, 50, 300, 900]) }), metadata: () => maybe({ usage: () => ({ totalOutputTokens: 70 }), compressionSummary: () => true, instruction: line }, 0.5) }, 0.3);
const tool = (id: string) => ({ ...maybe({ id: () => id, apiName: () => pick(['search', 'read', '']), identifier: () => 'web', arguments: () => pick(['{"q":"x"}', words(30)]), type: () => 'builtin' }, 0.95), ...maybe({ thoughtSignature: () => 'c2ln', result: () => maybe({ content: body }, 0.9) }, 0.2) });
const reasoning = () => pick(['', line(), { content: line(), signature: 'abc' }, null, {}]);
const file = () => ({ id: pick(['f1', 'f2', 'f3']), name: 'a.csv', fileType: 'text/csv', size: 12, url: 'https://x/y', content: pick(['', line(), 'a,b\n'.repeat(1200), 'z'.repeat(4100), 'row '.repeat(1001), 'ab\n'.repeat(1300) + 'q'.repeat(4500) + '\nend', null]), ...maybe({ originalCharCount: () => pick([null, 3, 9000]) }, 0.3) });
const media = () => some(2, () => ({ id: 'i', url: 'u', ...maybe({ alt: () => 'pic.png' }, 0.8) }));
const block = () => ({ ...maybe({ content: body, reasoning }, 0.8), ...maybe({ tools: () => some(2, () => tool('t')) }, 0.6), ...usage() });
const wrapped = () => pick([
  () => ({ role: pick(['assistantGroup', 'supervisor']), content: 'c', children: some(2, block) }),
  () => ({ role: pick(['tasks', 'groupTasks']), content: 'c', tasks: some(2, () => ({ ...block(), ...maybe({ metadata: () => ({ instruction: line() }), agentName: () => pick(['Bot', '']), meta: () => ({ avatar: '$&' }) }) })) }),
  () => ({ role: 'agentCouncil', content: 'c', members: some(2, () => ({ role: pick(['assistant', 'assistantGroup']), ...block(), ...maybe({ children: () => some(1, block) }, 0.4) })) }),
  () => ({ role: 'task', ...block(), ...maybe({ metadata: () => ({ instruction: line() }) }) }),
])();

let next = 0;
/** Turns of a conversation as stored rows, with ids. */
const rowsOf = (steps: number) => {
  const rows: any[] = [];
  const add = (row: any) => rows.push({ id: chance(0.98) ? `m${++next % 1000}` : undefined, ...row });
  add({ role: 'user', content: body() });
  for (let i = 0; i < steps; i++) {
    const calls = chance(0.7) ? some(3, () => tool(`c${int(9)}`)) : undefined;
    add({ role: 'assistant', content: body(), ...(calls && { tools: calls }), ...usage(), ...maybe({ reasoning }, 0.2) });
    const parentId = rows.at(-1).id;
    for (const call of calls ?? []) if (chance(0.95)) add({ role: 'tool', content: body(), ...maybe({ tool_call_id: () => call.id, parentId: () => parentId, plugin: () => ({ identifier: call.identifier, apiName: call.apiName }) }, 0.9), ...maybe({ pluginError: () => pick(['broken', { message: 'no' }, { body: { message: 'deep' } }, { type: 'x' }]) }, 0.15) });
    if (chance(0.25)) add({ role: 'user', content: body(), ...maybe({ fileList: () => some(2, file), imageList: media }, 0.15) });
  }
  return rows;
};
const group = () => ({ id: `g${++next % 1000}`, role: 'compressedGroup', content: pick(['Summary', '', words(200)]), ...maybe({ lastMessageId: () => 'last' }) });
const conversation = (steps: number) => {
  const rows = rowsOf(steps);
  for (let i = int(4) - 1; i > 0; i--) rows.unshift(group());
  if (chance(0.15)) rows.splice(int(rows.length), 0, wrapped());
  if (chance(0.05)) rows.unshift({ id: 's', role: 'system', content: pick(['old summary', '']), metadata: { compressionSummary: true } });
  return rows;
};

const parts = () => some(3, () => pick([{ type: 'text', text: line() }, { type: 'image_url' }, { type: 'video_url' }, { type: 'audio_url' }, { type: 'text' }, null, { type: 'file_url', text: 'a' }]));
const inline = () => pick(['<files_info>a b</files_info>', 'say <files_info>one</files_info> and <files_info>two</files_info> end', '<files_info>open', '</files_info> <files_info>x</files_info>']);
const sent = () => ({ role: pick(['system', 'user', 'user', 'assistant', 'tool']), ...maybe({ content: () => pick([line(), inline(), parts(), null, { a: 1 }]), reasoning, reasoning_content: line, tool_call_id: () => pick(['call_1', '']), tool_calls: () => some(2, () => maybe({ id: () => 'call_1', type: () => 'function', function: () => maybe({ name: () => 'web____search', arguments: () => '{"q":"x"}' }), thoughtSignature: () => 'c2ln' }, 0.8)) }, 0.5) });
const definitions = () => some(2, () => ({ type: 'function', function: { name: 'web____search', description: words(30), parameters: { type: 'object' } } }));

const ago = (ms: number) => new Date(NOW - ms).toISOString();
const GAPS = [0, 1000, 299_999, 300_000, 300_001, 3_599_999, 3_600_000, 3_600_001, 9_000_000, -5000];
const MODELS = [{ model: 'big', provider: 'anthropic' }, { model: 'small', provider: 'deepseek' }, { model: 'big', provider: 'deepseek' }];
const timing = (gap: number) => ({ ...maybe({ createdAt: () => pick([ago(gap), NOW - gap, '', 'junk', null]) }, 0.85), ...maybe({ metadata: () => ({ promptCache: maybe({ requestStartedAt: () => NOW - gap, ttlSeconds: () => pick([300, 3600]) }, 0.97) }) }, 0.35), ...maybe({ model: () => pick(['big', 'big', 'small', '']), provider: () => pick(['anthropic', 'deepseek']) }, 0.3) });

const choose = async ({ window, messages, accounting, previews, model, pendingId, summarizer, rates }: any) => {
  const stop = new Error('sent');
  const host = {
    operation: { operationId: 'op', stepIndex: 1 },
    transports: {
      compression: { resolveInputRate: async (m: any) => (m.model === model.model && m.provider === model.provider ? rates[0] : rates[1]) ?? undefined, resolveModel: async () => summarizer ?? undefined },
      context: { build: async () => ({ contextAccounting: accounting, resolvedTools: {}, messages: [{ role: 'user' }] }) },
      llm: { retryPolicy: {}, runAttempt: () => {} },
      messages: { findById: async () => undefined, update: async () => {} },
      stream: { publishChunk: async () => {}, publishEvent: async () => Promise.reject(stop), publishError: async () => {} },
    },
  };
  const compressionBudget = budget.getCompressionBudgetPayload({ enabled: true, maxWindowToken: window ?? undefined }, messages);
  try {
    const { nextContext } = await callLlm(host)({ type: 'call_llm', payload: { ...model, assistantMessageId: pendingId, attachmentPreviewFileIds: previews, compressionBudget, messages } }, { messages, stepCount: 1 });
    const { cache, cheapModelOnly, currentTokenCount } = nextContext.payload;
    return { cache, cheapModelOnly: !!cheapModelOnly, tokens: currentTokenCount };
  } catch (error) {
    if (error !== stop) throw error;
    return null;
  }
};

const renderFiles = ({ message, previews }: any) => filesPrompts({ addUrl: false, ...message, messageId: message.id, previewFileIds: new Set(previews) });
/** The fixed part of the instruction is checked once, by the case `instruction`. */
const FIXED = 'closing remarks or questions.';
const compress = async ({ messages, rows, threadId, keep, warm, cheapOnly, toolChoice, model, summarizer, stored, summary = 'New summary' }: any) => {
  const attempts: any[] = [];
  let created: any, instruction: any, hasKept: any, result: any;
  // Each round lets one more attempt fail, until none is left.
  for (let failures = 0; ; failures++) {
    let left = failures;
    const answer = async () => {
      if (left-- > 0) throw new Error('down');
      return { content: summary };
    };
    const host = {
      operation: { agentId: 'agent', operationId: 'op', stepIndex: 1, threadId: threadId ?? undefined, topicId: 'topic' },
      transports: {
        compression: {
          buildPrefixInstruction: (input: any) => (instruction = compressContextPrefixInstruction(input).split(FIXED)[1]),
          buildPrompt: async (input: any) => ({ messages: [(hasKept = input.hasKeptRecentHistory)] }),
          createGroup: async (input: any) => ((created = input), { messageGroupId: 'new', messagesToSummarize: [] }),
          finalizeGroup: async () => ({ messages: stored }),
          resolveModel: async () => summarizer ?? undefined,
        },
        context: { build: async () => ({}) },
        llm: { stream: answer, streamWithContext: answer },
        messages: { findById: async () => undefined, query: async () => rows },
      },
    };
    const payload = { cache: { ttlMs: 1, warm }, cheapModelOnly: cheapOnly, currentTokenCount: 1, keepRecentTokens: keep, messages, parentMessageId: 'parent', ...(warm && { prefix: { ...model, payload: {} } }) };
    const { events, newState, nextContext } = await compressContext(host)({ type: 'compress_context', payload }, { messages, modelRuntimeConfig: model, stepCount: 1, toolChoice });
    if (!created) return null;
    const done = events.find((event: any) => event.type === 'compression_complete');
    if (!done && summary !== 'New summary') return events.at(-1).error.message;
    if (!done) break;
    attempts.push({ strategy: done.strategy, model: done.model, provider: done.provider });
    result = { messages: newState.messages, parentId: nextContext.payload.parentMessageId ?? null };
  }
  return { attempts, groupIds: created.sourceGroupIds, hasKept: hasKept ?? null, instruction: instruction ?? null, messageIds: created.messageIds, ...result };
};

const resourceMessage = () => {
  const [identifier, apiName, args] = pick([
    ['lobe-browser', 'navigate', { url: pick(['https://a', 'https://b<', ' https://c ']) }],
    ['lobe-cloud-sandbox', 'editFile', { path: `/e${int(30)}` }], ['lobe-cloud-sandbox', 'writeFile', { path: '/w' }], ['lobe-cloud-sandbox', 'readFile', { path: `/e${int(30)}` }],
    ['lobe-cloud-sandbox', 'moveFiles', { operations: pick([[{ destination: '/to' }, null], 'x']) }],
    ['lobe-local-system', 'editFile', { file_path: '/l', path: '/no' }], ['lobe-local-system', 'writeFile', { path: '/lw' }], ['lobe-local-system', 'readFile', { path: pick(['/l', '/w', '/lw', 'x'.repeat(513), 'x'.repeat(512), 'a\nb', '\u007F', 5]) }],
    ['lobe-local-system', 'moveFiles', { items: [{ newPath: '/n' }, {}] }], ['lobe-local-system', 'runCommand', { path: '/r' }],
    ['lobe-web-browsing', 'crawlMultiPages', { urls: pick([['https://a', 'https://d', 5], 'https://e']) }], ['lobe-web-browsing', 'crawlSinglePage', { url: `https://p/${int(25)}` }],
    ['builtin-skills', 'activateSkill', {}], ['lobe-activator', 'activateTools', {}], ['lobe-skills', 'other', {}], ['web', 'x', {}],
  ] as const) as any;
  return { ...maybe({ role: () => 'tool' }, 0.97), plugin: { identifier, apiName, arguments: chance(0.95) ? JSON.stringify(args) : pick(['{', 'null', '[]']) }, ...maybe({ pluginState: () => ({ name: pick(['One', 'Two']), activatedSkills: [{ name: `S${int(20)}` }, null] }) }, 0.9), ...maybe({ pluginError: () => pick(['x', '']), pluginIntervention: () => ({ status: pick(['approved', 'none', 'rejected', null]) }) }, 0.15) };
};
const older = () => pick([null, maybe({ modifiedFiles: () => some(25, () => `/e${int(30)}`), readFiles: () => some(25, () => `/e${int(30)}`), urls: () => ['https://a'], skills: () => pick([['One'], 'x']) })]);

const unit = () => ({ name: pick(['textInput', 'textInput', 'textOutput']), ...pick([{ strategy: 'fixed', rate: 3 }, { strategy: 'tiered', tiers: pick([[{ rate: 1.25, upTo: 1 }, { rate: 2 }], [{ rate: 2 }], []]) }, { strategy: 'lookup', lookup: { pricingParams: pick([['ttl'], ['size']]), prices: pick([{ '1h': 6, '5m': 4 }, { a: 7 }, {}]) } }, { strategy: 'other' }]) });

const inputRate = (pricing: any) => {
  const rate = getTextInputUnitRate(pricing);
  return (rate !== undefined && pricing.currency === 'CNY' ? rate / USD_TO_CNY : rate) ?? null;
};

const contextOf = (input: any) => countContextTokens({ messages: input.messages, options: { previewFileIds: new Set(input.previews) } }).messages.map((m: any) => m.total);

(async () => {
  await record('prompts', {}, () => [chainCompressContext([]).messages[0], compressContextPrefixInstruction({ hasPreservedUserMessage: false, keptRecentMessageCount: 0 })]);
  // A long idle conversation that is compressed early, and what stops that one by one.
  const idle = { window: 1_000_000, model: MODELS[0], summarizer: MODELS[1], rates: [3, 0.3], previews: [], pendingId: 'pending', accounting: { bySource: { toolDefinition: 0 }, system: 0, total: 100_000 } };
  const spoken = (last: object, tokens = 90_000) => [{ id: 'q', role: 'user', content: 'go' }, { id: 'long', role: 'assistant', content: 'c', usage: { totalOutputTokens: tokens } }, { id: 'last', role: 'assistant', content: 'x', usage: { totalOutputTokens: 9000 }, createdAt: ago(9_000_000), ...last }, { id: 'now', role: 'user', content: 'more' }];
  const early = (change: object, last: object = {}, tokens?: number) => record('choose', { ...idle, messages: spoken(last, tokens), ...change }, choose);
  for (const rates of [[3, 0.3], [2, 0.3], [1.99, 0.3], [3, 3], [3, null], [null, 0.3]]) await early({ rates });
  for (const summarizer of [null, MODELS[0], { ...MODELS[0], provider: 'deepseek' }]) await early({ summarizer });
  for (const gap of GAPS) for (const row of [{ createdAt: ago(gap) }, { metadata: { promptCache: { requestStartedAt: NOW - gap, ttlSeconds: 300 } } }, { metadata: { promptCache: { requestStartedAt: NOW - gap, ttlSeconds: 7200 } }, createdAt: ago(9e6) }, { children: [{ createdAt: ago(gap) }] }, { children: [{ createdAt: ago(9e6) }, { createdAt: ago(gap) }, { createdAt: ago(8e6) }] }, { createdAt: undefined }]) await early({}, row);
  for (const own of [{ model: '' }, { model: 'other' }, { model: MODELS[0].model }, { provider: '' }, { provider: 'other' }, { provider: MODELS[0].provider }]) await early({ window: 100_000 }, { createdAt: ago(1000), ...own });
  for (const content of ['<files_info></files_info>', 'a<files_info></files_info>b', 'a</files_info><files_info>b']) await record('request', { messages: [{ role: 'user', content }], tools: [] }, (input: any) => countRequestPayloadTokens(input));
  for (const tokens of [70_999, 71_000, 79_998, 79_999, 80_000, 80_001]) await early({}, {}, tokens);
  for (const total of [79_999, 80_000, 80_100]) for (const system of [0, 100]) for (const toolDefinition of [0, 100]) await early({ accounting: { bySource: { toolDefinition }, system, total } }, {}, 90_000);
  // The smallest history worth compressing, around every bound.
  for (const window of [10_000, 200_000, 400_000]) for (const summaries of [0, 1, 2]) for (const counted of [0, summaries]) for (const step of [-2, -1, 0, 1]) {
    const older = Array.from({ length: summaries }, (_, i) => ({ id: `g${i}`, role: 'compressedGroup', content: words(100) }));
    const threshold = Math.floor(window * (summaries > 0 ? 0.65 : 0.5));
    const enough = Math.min(Math.max(Math.floor(threshold * 0.15), 8000), Math.floor(threshold * 0.5));
    const messages = [...older, { id: 'q', role: 'user', content: words(90) }, { id: 'long', role: 'assistant', content: 'c', usage: { totalOutputTokens: Math.floor(enough / 1.25) - 90 - 100 * counted + step } }, { id: 'now', role: 'user', content: 'more' }];
    await record('choose', { ...idle, window, messages, accounting: { ...idle.accounting, total: window } }, choose);
  }
  for (const step of [-2, -1, 0, 1]) await record('choose', { ...idle, window: 100_000, messages: [{ id: 'q', role: 'user', content: words(90) }, { id: 'long', role: 'assistant', content: 'c', usage: { totalOutputTokens: 6310 + step } }, { id: 'tail', role: 'assistant', content: 'c', usage: { totalOutputTokens: 7400 } }, { id: 'now', role: 'user', content: 'more' }] }, choose);
  for (const gap of GAPS) for (const metadata of [undefined, { promptCache: { requestStartedAt: NOW - gap, ttlSeconds: 3600 } }]) await early({ window: 100_000 }, { createdAt: ago(gap), metadata });
  for (const pluginError of ['', 'broken', 0, { message: 'a', body: { message: 'b' } }, { body: { message: 'b' } }, { type: 'x' }]) await record('summarize', { messages: [{ role: 'tool', content: '', pluginError }], existing: '', kept: false }, (input: any) => chainCompressContext(input.messages, input.existing, { hasKeptRecentHistory: input.kept }).messages[1]);
  for (const row of [...[1, 0, -1, 2].map((totalOutputTokens) => ({ role: 'assistant', content: 'two words', usage: { totalOutputTokens } })), ...[{}, { agentName: 'Bot' }, { meta: { avatar: 'Avatar' } }].map((name) => ({ role: 'task', content: 'done', metadata: { instruction: 'go' }, ...name }))]) await record('context', { messages: [row], previews: [] }, contextOf);
  for (const role of ['assistant', 'assistantGroup', 'supervisor', 'user', 'tool']) await early({ window: 100_000 }, { role, children: [], createdAt: ago(1000) });
  for (const summary of ['', ' \n']) await record('emptySummary', { messages: [{ id: 'a', role: 'assistant', content: 'x' }], rows: [{ id: 'a', role: 'assistant', content: 'x' }], threadId: null, keep: 0, warm: false, cheapOnly: false, model: MODELS[0], summarizer: null, stored: [], summary }, compress);
  // Values that are there but count as missing.
  for (const empty of FALSY) {
    await record('context', { messages: [{ role: 'tool', content: 'x', tool_call_id: empty }, { role: 'assistant', content: '', tools: [{ id: 't', result: empty }, { id: 't', result: { content: empty } }] }], previews: [] }, contextOf);
    await record('request', { messages: [{ role: 'tool', content: 'x', tool_call_id: empty }], tools: [] }, (input: any) => countRequestPayloadTokens(input));
    for (const link of [{ parentId: empty }, { tool_call_id: empty }]) for (let keep = 0; keep < 40; keep += 4) await record('cut', { rows: [{ id: empty, role: 'assistant', content: words(10), tools: [{ id: empty }] }, { id: 'u', role: 'user', content: words(10) }, { id: 'v', role: 'assistant', content: words(10) }, { id: 't', role: 'tool', content: words(10), ...link }], keep }, (input: any) => findCompressionCutIndex(input.rows, input.keep));
    await record('compress', { messages: [{ id: 'm', role: 'assistant', content: 'x' }, { id: empty, role: 'user', content: 'now' }], rows: [{ id: 'm', role: 'assistant', content: words(50), threadId: null }], threadId: null, keep: 0, warm: false, cheapOnly: false, model: MODELS[0], summarizer: MODELS[1], stored: [{ id: empty, role: 'user', content: 'other' }, { id: 'new', role: 'compressedGroup' }] }, compress);
    for (const status of [empty, 'none', 'approved', 'pending']) await record('resources', { messages: [{ role: 'tool', plugin: { identifier: 'lobe-cloud-sandbox', apiName: 'writeFile', arguments: '{"path":"/w"}' }, pluginError: status === empty ? undefined : empty, pluginIntervention: { status } }], previous: [] }, (input: any) => collectCompressionResources(input.messages, input.previous) ?? null);
    for (const role of ['assistant', 'compressedGroup']) for (const stored of [[], [{ id: empty, role: 'assistant', content: 'other' }]]) await record('compress', { messages: [{ id: 'm', role: 'assistant', content: 'x' }, { id: empty, role, content: 'x' }], rows: [{ id: 'm', role: 'assistant', content: words(50), threadId: null }, { id: empty, role, content: 'x', threadId: null }], threadId: null, keep: 5, warm: false, cheapOnly: false, model: MODELS[0], summarizer: MODELS[1], stored: [...stored, { id: 'new', role: 'compressedGroup' }] }, compress);
  }
  for (let size = 0; size < 12; size++) for (const name of [{}, { agentName: 'Sub Agent' }]) await record('context', { messages: [{ role: 'task', content: 'x', metadata: { instruction: 'a'.repeat(1 + size) }, ...name }], previews: [] }, contextOf);
  for (const id of ['\uffff', 'a\uffffb']) await record('files', { message: { id, fileList: [], imageList: [{ id: 'i', url: 'u' }] }, previews: [] }, renderFiles);
  for (const window of [4, 6, 8, 10]) for (const total of [3, 100]) for (const content of ['', words(20)]) await record('choose', { ...idle, window, messages: [{ id: 'q', role: 'assistant', content }, { id: 'now', role: 'user', content: '' }], accounting: { bySource: { toolDefinition: 0 }, system: total, total } }, choose);
  for (const total of [39_999, 40_000, 40_001]) await record('choose', { ...idle, window: 100_000, messages: spoken({}), accounting: { ...idle.accounting, total } }, choose);
  for (const length of [4000, 4001, 99_999, 100_000, 100_001]) for (const originalCharCount of [undefined, length, length + 1]) await record('previews', { messages: [{ id: 'u', role: 'user', content: '', fileList: [{ id: 'f', content: 'word '.repeat(20_001).slice(0, length), originalCharCount }] }], threshold: 10 }, (input: any) => [...planAttachmentPreviews(input).previewFileIds]);
  for (const pricingParams of [['ttl'], ['size'], ['size', 'ttl'], undefined]) for (const prices of [{ '1h': 6, '5m': 4 }, { '1h': 6 }, {}]) await record('rate', { units: [{ name: 'textInput', strategy: 'lookup', lookup: { pricingParams, prices } }] }, inputRate);
  const large = { messages: [{ id: 'u', role: 'user', content: 'x', fileList: [{ id: 'f', content: 'word '.repeat(3000) }] }] };
  let limit = 0;
  while (planAttachmentPreviews({ ...large, threshold: limit }).previewFileIds.size > 0) limit++;
  for (const threshold of [limit - 1, limit]) await record('previews', { ...large, threshold }, (input: any) => [...planAttachmentPreviews(input).previewFileIds]);
  for (const key of ['children', 'members', 'tasks', 'compressedMessages', 'pinnedMessages', 'messages', 'tools', 'result', 'other']) for (const nested of [{ id: 'm' }, [{ id: 'm' }]])
    await record('compress', { messages: [{ id: 'g', role: 'user', [key]: nested }], rows: [{ id: 'm', role: 'assistant', content: 'x', threadId: null }], threadId: null, keep: 0, warm: false, cheapOnly: false, model: MODELS[0], summarizer: MODELS[1], stored: [] }, compress);
  // The user message stays as the run shows it, not as it is stored.
  for (const keep of [0, 1, 1e6]) for (const stored of [[], [{ id: 'q', role: 'user', content: 'stored' }]]) {
    const rows = [{ id: 'old', role: 'assistant', content: words(50), threadId: null }, { id: 'q', role: 'user', content: 'stored', threadId: null }, { id: 'r', role: 'assistant', content: 'reply', threadId: null }];
    for (const extra of [[], [{ id: 'g', role: 'compressedGroup', content: 'x', threadId: null }]]) await record('compress', { messages: [...extra, rows[0], { ...rows[1], content: 'shown' }, rows[2]], rows: [...extra, ...rows], threadId: null, keep, warm: false, cheapOnly: false, model: MODELS[0], summarizer: MODELS[1], stored: [...stored, { id: 'new', role: 'compressedGroup' }] }, compress);
  }
  // The first length a preview makes shorter, and the last it does not.
  const isShorter = (length: number) => planAttachmentPreviews({ messages: [{ id: 'u', role: 'user', content: '', fileList: [{ id: 'f', content: 'z'.repeat(length) }] }], threshold: 0 }).previewFileIds.size > 0;
  let edge = 4001;
  while (!isShorter(edge)) edge++;
  for (const length of [edge - 1, edge]) await record('previews', { messages: [{ id: 'u', role: 'user', content: '', fileList: [{ id: 'f', content: 'z'.repeat(length) }] }], threshold: 0 }, (input: any) => [...planAttachmentPreviews(input).previewFileIds]);
  // Rows of one token each: keep picks the cut, and only links between rows move it.
  for (const link of [{ tool_call_id: 'c' }, { parentId: 'a' }, { tool_call_id: 'c', parentId: 'b' }, { tool_call_id: 'gone', parentId: 'z' }, {}])
    for (let keep = 0; keep < 14; keep++)
      await record('cut', { keep, rows: [{ id: 'q', role: 'user', content: 'x' }, { id: 'a', role: 'assistant', content: 'x', tools: [{ id: 'c' }] }, { id: 's', role: 'user', content: 'x' }, { id: 'b', role: 'assistant', content: 'x' }, { id: 'r', role: 'tool', content: 'x', ...link }, { id: 'z', role: 'user', content: 'x' }] }, (input: any) => findCompressionCutIndex(input.rows, input.keep));
  for (const id of ['msg_abc', 'é', '😀', 'x😀y', '\ud83d', 'a'.repeat(30)]) await record('files', { message: { id, imageList: [{ alt: 'a' }, {}], videoList: [{ alt: 'b' }], audioList: [{ alt: 'c' }], fileList: [file(), file()] }, previews: [] }, renderFiles);
  for (const content of [undefined, null, '', ' ', 'word', line(), 'x'.repeat(60), 'x'.repeat(61), '😀'.repeat(60), '😀'.repeat(61)]) for (const toolNames of [undefined, [], ['a'], ['a', '', 'b']]) for (const keptRecentMessageCount of [0, 1, 3])
    await record('instruction', { hasPreservedUserMessage: chance(0.5), keptRecentMessageCount, keptTailStart: { role: 'assistant', content, toolNames } }, (input: any) => compressContextPrefixInstruction(input).split(FIXED)[1]);
  for (const size of [999, 1000, 1001, 2000, 2001]) await record('summarize', { messages: [{ role: 'assistant', content: '', tools: [{ arguments: 'a'.repeat(size) }] }, { role: 'tool', content: 'r'.repeat(size) }, { role: 'tool', content: 'n'.repeat(80_000) }], existing: '', kept: false }, (input: any) => chainCompressContext(input.messages, input.existing, { hasKeptRecentHistory: input.kept }).messages[1]);
  for (const size of [79_999, 80_000]) await record('summarize', { messages: [{ role: 'tool', content: 'old '.repeat(600) }, { role: 'tool', content: 'n'.repeat(size) }], existing: '', kept: false }, (input: any) => chainCompressContext(input.messages, input.existing, { hasKeptRecentHistory: input.kept }).messages[1]);
  await record('resources', { messages: [], previous: [Object.fromEntries(['modifiedFiles', 'readFiles', 'skills', 'urls'].map((kind) => [kind, Array.from({ length: 25 }, (_, i) => `${kind} ${i}`)]))] }, (input: any) => collectCompressionResources(input.messages, input.previous) ?? null);
  for (const roles of [['user'], ['assistant'], []]) await record('compress', { messages: roles.map((role) => ({ id: 'a', role, content: 'x' })), rows: [{ id: 'a', role: roles[0], content: 'x' }], threadId: null, keep: 0, warm: true, cheapOnly: false, model: MODELS[0], summarizer: null, stored: [] }, compress);

  for (let i = 0; i < rounds * 3; i++) {
    const cutRows = [...rowsOf(int(3)), ...rowsOf(int(2))].map((row, n) => ({ ...row, id: `r${n}`, was: row.id, ...(row.role !== 'tool' && chance(0.5) && { content: 'x' }) }));
    // A message that arrived while the tools ran stands between a call and its result.
    if (cutRows.length > 2 && chance(0.6)) cutRows.splice(1 + int(cutRows.length - 1), 0, { id: 'steer', role: pick(['user', 'assistant']), content: 'x' });
    const placed = new Map(cutRows.map((row) => [row.was, row.id]));
    for (const row of cutRows) if (row.parentId) row.parentId = chance(0.5) ? placed.get(row.parentId) : undefined;
    const sizes = countContextTokens({ messages: cutRows }).messages.map((m: any) => m.total).reverse();
    const tail = sizes.slice(0, 1 + int(sizes.length)).reduce((a: number, b: number) => a + b, 0);
    await record('cut', { rows: cutRows.map(({ was: _, ...row }) => row), keep: Math.max(0, tail + pick([-1, 0, 0, 1])) }, (input: any) => findCompressionCutIndex(input.rows, input.keep));
    await record('files', { message: { ...maybe({ id: () => `msg_${int(999)}` }, 0.9), ...maybe({ fileList: () => some(2, file), imageList: media, videoList: media, audioList: media }) }, previews: some(1, () => 'f1') }, renderFiles);
    await record('request', { messages: some(4, sent), tools: definitions() }, (input: any) => countRequestPayloadTokens(input));
    await record('context', { messages: [...some(2, wrapped), ...rowsOf(1), { id: 'u1', role: 'user', content: line(), fileList: some(2, file), imageList: media(), videoList: media(), audioList: media() }], previews: some(2, () => pick(['f1', 'f2'])) }, contextOf);
    const attached = [...rowsOf(1), { id: '😀u', role: 'user', content: line(), fileList: [file(), ...some(2, file)] }];
    await record('previews', { messages: attached, tools: definitions(), threshold: pick([100, 1000, 1600, 3000, 5000]) }, (input: any) => [...planAttachmentPreviews(input).previewFileIds]);
    await record('threshold', { window: pick([null, 0, 1000, 8001, 32_768, 200_000, 1_000_000]), messages: pick([[], conversation(0), [{ id: 's', role: 'system', content: pick(['old', '']), metadata: pick([{ compressionSummary: true }, { compressionSummary: '' }, {}]) }], [{ id: 'g', messageGroupType: 'compression', content: pick(['x', '']) }]]) }, ({ window, messages }: any) => {
      const config = { maxWindowToken: window ?? undefined };
      return [budget.getCompressionThresholdFor(config, messages), budget.getKeepRecentTokensFor(config, messages)];
    });

    for (let j = 0; j < 3; j++) {
      const cold = chance(0.55);
      const messages = conversation(cold ? 1 : 1 + int(4));
      const gap = cold ? pick([3_600_000, 9_000_000, 9_000_000, 3_599_999]) : pick(GAPS);
      if (cold) messages.splice(1, 0, { id: 'long', role: 'assistant', content: 'c', usage: { totalOutputTokens: pick([79_000, 81_000, 200_000]) } });
      messages.push({ id: 'last', ...(chance(0.8) ? { role: 'assistant', content: line() } : { role: 'assistantGroup', children: some(2, () => ({ content: 'c', ...maybe({ createdAt: () => ago(pick(GAPS)) }) })) }), ...timing(gap) });
      if (chance(0.6)) messages.push({ id: 'now', role: 'user', content: line() });
      if (chance(0.3)) messages.push({ id: 'pending', role: 'assistant', content: '', createdAt: ago(0) });
      const sum = countContextTokens({ messages }).rawTotal;
      const system = pick([0, 0, 500, 3000]);
      const accounting = { bySource: { toolDefinition: pick([0, 100]) }, system, total: pick([sum + system, sum + system, sum + system + 2000, Math.floor(sum / 2), 80_000 + system]) };
      const window = cold ? pick([null, 400_000, 1_000_000]) : pick([null, 1000, 2000, 4000, 8000, 20_000]);
      const model = pick([MODELS[0], MODELS[0], MODELS[2]]);
      await record('choose', { window, messages, accounting, previews: some(1, () => 'f1'), model, pendingId: 'pending', summarizer: chance(0.9) ? pick([MODELS[1], MODELS[1], MODELS[1], model]) : null, rates: pick([[3, 0.3], [3, 0.3], [2, 0.3], [1.99, 0.3], [3, 3], [null, 1], [3, null]]) }, choose);

      const rows = conversation(1 + int(4));
      for (const row of rows) if (chance(0.15) || row.role === 'compressedGroup') Object.assign(row, maybe({ threadId: () => pick([null, null, null, 't1']) }, 0.9));
      // Without an id the runtime recognizes the user message as the same object, which JSON loses.
      const shown = rows.filter((row) => (row.id || row.role !== 'user') && chance(0.93)).map((row) => (chance(0.1) ? { id: 'group', role: 'assistantGroup', children: [row] } : row));
      const stored = pick([[{ id: 'new', role: 'compressedGroup' }], [...rows.slice(-int(3) - 1), { id: 'new', role: 'compressedGroup' }], [{ id: 'new', role: 'compressedGroup' }, ...rows.slice(-1)]]);
      const [main, cheap] = [MODELS[0], pick([MODELS[1], MODELS[1], MODELS[0], null])];
      await record('compress', { messages: shown, rows, threadId: pick([null, null, 't1']), keep: pick([0, 150, 300, 600, 1200]), warm: chance(0.5), cheapOnly: chance(0.25), toolChoice: pick([undefined, undefined, 'auto', 'required', { type: 'function' }]), model: main, summarizer: cheap, stored: stored.filter((row) => row.id) }, compress);
    }
    const history = [...rowsOf(2), ...some(2, () => ({ role: 'tool', content: pick(['r'.repeat(2001), 'r'.repeat(1999) + '😀', 'big'.repeat(27_000)]), plugin: { identifier: 'web' } })), ...(chance(0.3) ? [{ role: 'assistant', content: '', tools: [{ arguments: 'a'.repeat(1001) }] }] : [])];
    await record('summarize', { messages: pick([history, history.reverse(), []]), existing: pick(['', ' ', 'Old\n\nsummary']), kept: chance(0.5) }, (input: any) => chainCompressContext(input.messages, input.existing, { hasKeptRecentHistory: input.kept }).messages[1]);
    await record('resources', { messages: some(40, resourceMessage), previous: some(2, older) }, (input: any) => collectCompressionResources(input.messages, input.previous) ?? null);
    await record('rate', maybe({ currency: () => pick(['USD', 'CNY']), units: () => some(3, unit) }, 0.9), inputRate);
  }
  process.exit(0);
})();
