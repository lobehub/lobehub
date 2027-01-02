/**
 * Generates model calls that reach the branches of the request conversion, to
 * compare pkg/modelruntime with the TypeScript runtime. The same seed gives
 * the same calls.
 *
 *   tsx scripts/generate-calls.mts <call set> <seed> <count> <blob directory> > calls.jsonl
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const [api, seed, count, blobs] = process.argv.slice(2);
let state = Number(seed) >>> 0;
const random = () => {
  state = (state + 0x6d_2b_79_f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};
const chance = (p: number) => random() < p;
const pick = <T,>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
const int = (max: number) => Math.floor(random() * max);

const stableDigest = (value: unknown) => {
  const canonical = (v: any): any =>
    Array.isArray(v)
      ? v.map(canonical)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, x]) => [k, canonical(x)]),
          )
        : v;
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
};

// --- media -----------------------------------------------------------------
const files = readdirSync(blobs).filter((name) => /^[\da-f]{64}$/.test(name));
const manifest: { blob: string; mimeType: string; sent?: { blob: string; mimeType: string } }[] =
  JSON.parse(readFileSync(path.join(blobs, 'media.json'), 'utf8'));
for (const { blob } of manifest) if (!files.includes(blob)) throw new Error(`missing blob ${blob}`);

const others: { blob: string; kind: 'audio' | 'video'; mimeType: string }[] = JSON.parse(
  readFileSync(path.join(blobs, 'other.json'), 'utf8'),
);

const TEXTS = [
  'hello', '', '  ', '\n', '你好，世界 🌍', 'a\ud83db', '\udc00', '<b>&"quoted"\\ \u2028\u2029\u0000\u007f',
  '  padded \u00a0', 'line\nline\r\n\ttab', '<runtime_context>x</runtime_context>', '\ufeffbom', 'e\u0301 é',
  'x'.repeat(300),
];
const text = () => pick(TEXTS);
const NAMES = ['search', 'read_file', 'lobe-web____crawl', 'run', 'Zeta', 'alpha', 'write'];

const SCHEMAS: any[] = [
  { properties: {}, type: 'object' },
  { properties: { '2': { type: 'string' }, '10': {}, q: { description: '查询', type: 'string' }, '1': true }, required: ['q'], type: 'object' },
  { anyOf: [{ required: ['a'] }, { required: ['b'] }], properties: { a: { $ref: '#/anyOf/0' }, b: { items: { $ref: '#/$defs/x' } } }, type: 'object' },
  { $defs: { x: { oneOf: [{ $ref: '#/oneOf/1' }, { $id: 'n', $ref: '#/oneOf' }] }, y: { enum: [1], items: true } }, oneOf: [{ type: 'object' }], if: { a: 1 }, else: false, type: 'object' },
  { allOf: [], type: 'object', properties: { n: { default: 1e21, maximum: 0.1, minimum: -0, multipleOf: 1e-7 } } },
  { properties: { a: { then: { type: 'string' } } }, type: 'object' },
  {
    $defs: { y: { enum: [1], items: true } }, definitions: { d: { enum: [1, 2], type: 'number' } }, properties: {
      arr: { items: [{ type: 'string' }, true] }, list: { items: {}, type: ['array', 'null'] }, bool: { items: true }, both: { enum: ['', null, 'x'], type: ['string', 'null'] }, empty: { enum: [''], type: 'string' },
      num: { enum: [1], required: ['a'], type: 'number' }, obj: { properties: { z: false }, required: [], type: 'object' },
    }, required: 'arr', type: 'object',
  },
  // An argument that is itself named `description`, as the database tools have.
  {
    additionalProperties: false,
    properties: { description: { description: 'What this call does', type: 'string' }, database: { type: 'string' }, sql: { description: 'One statement', type: 'string' } },
    required: ['description', 'sql'], type: 'object',
  },
  undefined, null,
  { type: ['object', 'null'], additionalProperties: { type: 'string' }, properties: { e: { const: 'k', enum: ['a', null, 3] }, long: { format: 'uri', type: 'string', minLength: 1 } } },
];
const tool = (name: string) => ({
  function: {
    ...(chance(0.8) && { description: text() }),
    name,
    parameters: pick(SCHEMAS),
    ...(chance(0.1) && { strict: true }),
  },
  type: 'function',
});

const makeCall = (index: number, models: readonly string[], routes: readonly any[]) => {
  const route = structuredClone(pick(routes));
  if (api === 'gateways' || api === 'opencode') gemini = chance(0.3);
  const model = pick(models);
  // FOREIGN_IDS=1 adds calls that another provider numbered, and channels that
  // map a model to another family or to an endpoint ID.
  const foreignIds = !!process.env.FOREIGN_IDS;
  const mapped = chance(0.3)
    ? pick(foreignIds ? [...models, 'kimi-k3', 'claude-sonnet-5-5', 'ep-1', 'K2P5'] : models)
    : undefined;
  const routed = route.provider === 'lobehub';
  if (routed && openAI && chance(0.8)) route.channelId = 'ch_1';
  if (routed && openAI && chance(0.8)) route.routerId = 'router_1';
  /** Opaque model state as the runtime stores it, for this channel or for another one. */
  const scoped = (kind: string, protocol: string) => {
    const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
    const channel = routed
      ? (route.channelId ?? 'none')
      : digest('channel', gemini ? (route.options.baseURL ?? 'https://generativelanguage.googleapis.com') : (route.options.baseURL ?? '').trim(), 'offline');
    const fingerprint = digest(
      'scope', kind, route.provider, mapped ?? model, routed || gemini ? route.apiType : 'openai', protocol,
      routed ? (route.routerId ?? route.provider) : '', chance(0.8) ? channel : 'ch_2',
    );
    return pick([`lobe-scoped-state-v1:${kind}:${fingerprint}:state`, `lobe-scoped-state-v1:${kind}:${fingerprint}:state`, `lobe-scoped-state-v1:${kind}:${fingerprint}:`, 'raw']);
  };
  const assets: Record<string, any> = {};
  // Addresses that are not a file on a server: no content, no type, not base64, or no URL at all.
  const ODD = [
    '', ...['text/x-python', 'image/png', 'IMAGE/JPEG', 'image/svg+xml', 'video/mp4', 'audio/mpeg', ''].map((mime) => `data:${mime};base64,`),
    'data:;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1Pe', 'data:image/png,%89PNG%0D%0A%1A%0A%00%00', 'data:image/png;name=a b.png;base64,', 'DATA:image/gif;base64,R0lGODlhAQABAA==',
    'data:,', 'data:', 'data:image/png', 'data:image/pn\u00e9g;base64,', ' data:image/webp;base64,\n', 'data:video/mp4;codecs=x,abc', 'data:text/plain;charset=utf-8,hi%u4f60%zz',
    'blob:https://files.test/1', 'ftp://files.test/a.png', 'file:///a.png', 'not a url', '/a.png', 'https://', 'http://a b/c.png', 'mm_file://1',
  ];
  const image = () => {
    if (chance(0.08)) return pick(ODD);
    const kind = random();
    const media = pick(manifest);
    if (kind < 0.45) {
      const url = `https://files.test/${index}/${Object.keys(assets).length}.bin`;
      assets[url] = { source: { blob: media.blob, mimeType: chance(0.7) ? media.mimeType : pick(['image/png', '', 'application/octet-stream', 'IMAGE/JPEG; q=1']) }, ...(media.sent && { sent: media.sent }), ...head(media) };
      return url;
    }
    const data = readFileSync(path.join(blobs, media.blob));
    if (media.sent) assets[`sha256:${media.blob}`] = { sent: media.sent };
    const mime = chance(0.7) ? media.mimeType : pick(['image/png', 'image/jpg', 'text/plain', 'image/svg+xml']);
    return `data:${mime};base64,${data.toString('base64')}`;
  };
  /** What a HEAD request for the file answers. Signed links often refuse it. */
  const head = (media: { blob: string; mimeType: string }) =>
    (gemini || api === 'gateways') && {
      head: chance(0.3)
        ? null
        : {
            mimeType: chance(0.6) ? media.mimeType : pick(['image/jpg', 'IMAGE/PNG; q=1', 'audio/mpeg', 'image/gif', '', 'application/octet-stream']),
            ...(chance(0.9) && { bytes: chance(0.9) ? 100 : pick([0, 104_857_600, 104_857_601]) }),
          },
    };
  const part = (role: string): any => {
    const kind = random();
    if (kind < 0.55) return { text: text(), type: 'text' };
    if (kind < 0.8) return { image_url: { url: image(), ...(chance(0.2) && { detail: 'high' }) }, type: 'image_url' };
    if (role === 'assistant')
      return pick([
        { signature: chance(0.7) ? 'sig' : undefined, thinking: text(), type: 'thinking' },
        { data: 'xx', type: 'redacted_thinking' },
      ]);
    const other = (type: 'audio' | 'video') => {
      if (chance(0.1)) return pick(ODD);
      const media = pick(others.filter((item) => item.kind === type));
      if (chance(0.4)) return `data:${media.mimeType};base64,${readFileSync(path.join(blobs, media.blob)).toString('base64')}`;
      const url = `https://files.test/${index}/${Object.keys(assets).length}.${type}`;
      assets[url] = { source: { blob: media.blob, mimeType: media.mimeType }, ...head(media) };
      return url;
    };
    if (kind < 0.88) return { type: 'video_url', video_url: { url: pick([other('video'), 'data:video/mp4;base64,AAAA']) } };
    if (openAI && chance(set.audio ? 0.3 : 0.03)) return { audio_url: { url: other('audio'), ...(gemini && chance(0.4) && { mimeType: 'audio/webm; codecs=opus' }) }, type: 'audio_url' };
    return { text: text(), type: 'text' };
  };
  const content = (role: string): any =>
    chance(0.6) ? text() : Array.from({ length: int(4) }, () => part(role));

  const tools = chance(0.75) ? NAMES.filter(() => chance(0.6)).map(tool) : undefined;
  if (tools && chance(0.05)) tools.length = 0;
  if (gemini && tools && chance(0.1)) tools.push(tool(NAMES[0]), tool(NAMES[0]));
  const messages: any[] = [];
  const system = `You are ${text()} helpful.\n<tools>a</tools>\n${text()}`;
  if (chance(0.7)) messages.push({ content: chance(0.9) ? system : content('system'), role: 'system' });
  const ids: string[] = [];
  for (let turn = int(5); turn >= 0; turn--) {
    messages.push({ content: content('user'), role: 'user' });
    if (chance(0.1)) messages.push({ content: text(), role: 'system' });
    if (chance(0.25) && turn === 0) break;
    const calls = Array.from({ length: chance(0.5) ? 1 + int(3) : 0 }, () => {
      const id = foreignIds && chance(0.5)
        ? pick([`functions.${pick(NAMES)}:${ids.length}`, `a ${ids.length}\u0000调\ud83d`, `K${ids.length}-ü🌍`])
        : `call_${ids.length}${api === 'anchoring' ? pick(['', '|fc_1', '.ü🌍', '-'.repeat(60)]) : ''}`;
      ids.push(id);
      return {
        function: {
          arguments: pick(['{}', '{"q":"x","2":1,"1":2}', '', '[{"a":1.50}]', '{bad', 'null', '"s"', '{"n":1e400,"m":12345678901234567890}', '{"u":"\\ud83d"}', '{"u":"\ud83d"}']),
          name: pick(NAMES),
        },
        id,
        type: openAI && chance(0.05) ? 'custom' : 'function',
        ...(openAI && chance(0.1) && { thoughtSignature: scoped('thought_signature', gemini ? 'google_generate_content' : 'chat_completions') }),
        ...(openAI && chance(0.05) && { namespace: 'ns' }),
      };
    });
    const reasoning = pick<any>([
      undefined, undefined, { content: 'thought' }, { content: 'thought', signature: 'sig1' },
      { content: '' , signature: 's' }, { content: 'thought', signature: 'sig2', duration: 12 },
      ...(openAI
        ? [
            { content: 'thought', signature: scoped('reasoning', 'responses') },
            { signature: scoped('reasoning', 'responses') },
            {
              content: 'thought',
              responseItems: Array.from({ length: int(3) }, (_, i) => ({
                id: `rs_${i}`, summary: [{ text: text(), type: 'summary_text' }], type: 'reasoning',
                ...(chance(0.6) && { encrypted_content: scoped('reasoning', 'responses') }),
              })),
            },
          ]
        : []),
    ]);
    messages.push({
      content: content('assistant'),
      role: 'assistant',
      ...(reasoning && { reasoning }),
      ...(chance(0.6) && { model: pick([...models, 'gpt-5.5', 'claude-3-5-sonnet-20241022']) }),
      ...(chance(0.6) && { provider: pick(['anthropic', 'bedrock', 'lobehub', 'openai', route.provider]) }),
      ...(calls.length > 0 && { tool_calls: calls }),
    });
    for (const call of calls)
      if (chance(0.92))
        messages.push({ content: chance(0.85) ? text() : content('tool'), name: call.function.name, role: 'tool', tool_call_id: call.id, ...(openAI && chance(0.03) && { responsesOutput: pick(['out', [{ text: 'x', type: 'input_text' }]]) }) });
    if (chance(0.08)) messages.push({ content: content('tool'), role: 'tool', tool_call_id: 'orphan' });
    if (openAI && chance(0.02)) messages.push({ content: '', responsesTools: [{ name: 'native', type: 'function' }], role: 'system' });
    if (openAI && chance(0.03)) messages.at(-1).reasoning_content = text();
    if (chance(0.1) && messages.length > 2) {
      const [last] = messages.splice(-1);
      messages.splice(messages.length - 1, 0, last);
    }
  }

  // Tools an earlier turn activated, kept with its result.
  if (tools?.length && chance(api === 'anchoring' ? 0.3 : 0.1))
    for (const message of messages)
      if (chance(message.role === 'tool' ? 0.4 : 0.05)) message.toolsAdded = pick([[pick(tools).function.name], [pick(tools).function.name, 'gone'], [], tools.map((t) => t.function.name)]);

  const options: any = {
    ...(chance(0.8) && { user: 'user_1' }),
    metadata: { topicId: 'tpc_1', trigger: 'chat' },
  };
  const sure = api === 'anchoring';
  if (tools?.length && ids.length > 0 && (sure || chance(0.6))) {
    const names = tools.map((t) => t.function.name).filter(() => chance(0.4));
    if (sure && names.length === 0) names.push(tools[0].function.name);
    const revisions = Object.fromEntries(
      names.map((name) => [name, chance(0.95) ? stableDigest(tools.find((t) => t.function.name === name)) : 'old']),
    );
    const target = pick(ids);
    const revised = chance(0.6);
    if (sure || chance(0.6)) {
      const start = system.indexOf('<tools>');
      messages[int(messages.length)].toolActivationPlan = {
        results: [{ callId: target, content: `Activated ${names.join()}`, ...(revised && { definitionRevisions: revisions }), toolNames: names }],
        ...(chance(sure ? 0.2 : 0.5) && { system: { original: '<tools>a</tools>', replacement: pick(['', '<tools/>']), start } }),
      };
    }
    if (chance(0.6)) {
      const systems = messages.filter((m) => m.role === 'system' && typeof m.content === 'string' && m.content.trim());
      options.toolActivationContext = {
        additions: [{ afterToolCallId: target, ...(revised && { definitionRevisions: revisions }), ...(chance(0.5) && { instructions: text() }), names }],
        ...(chance(0.4) && { system: { current: systems.map((m) => m.content).join('\n\n'), initial: pick(['initial', '']) } }),
      };
    }
  }

  if (openAI && chance(0.03)) messages.push({ content: 'x '.repeat(pick([3000, 9000, ...(Number(count) > 1000 ? [120_000, 700_000, 1_050_000] : [])])), role: 'user' });

  const payload: any = {
    messages,
    model,
    ...(tools && { tools }),
    ...(chance(0.25) && { tool_choice: pick(['auto', 'none', 'required', 'any', { function: { name: NAMES[0] }, type: 'function' }]) }),
    ...(chance(0.6) && { temperature: pick([0, 0.5, 1, 1.3, 2, null]) }),
    ...(chance(0.4) && { top_p: pick([0, 0.4, 1, 1.5]) }),
    ...(chance(0.2) && { frequency_penalty: pick([0, 0.5]), presence_penalty: pick([0, 1.2]) }),
    ...(chance(0.4) && { max_tokens: pick([1, 1000, 64_000, 0]) }),
    ...(chance(0.4) && { thinking: pick([{ budget_tokens: 2048, type: 'enabled' }, { budget_tokens: 0, type: 'enabled' }, { type: 'adaptive' }, { type: 'disabled' }, { display: 'omitted', type: 'adaptive' }]) }),
    ...(chance(0.3) && { effort: pick(['low', 'high', 'xhigh', 'max']) }),
    ...(chance(0.3) && { reasoning_effort: pick(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) }),
    ...(chance(0.3) && { enabledContextCaching: chance(0.5) }),
    ...(chance(0.12) && { enabledSearch: true }),
    ...(chance(0.7) && { stream: chance(0.8) }),
    ...(chance(0.3) && { preserveThinking: chance(0.5) }),
    ...(chance(0.3) && { dropMismatchedThinking: chance(0.8) }),
  };
  if (openAI)
    Object.assign(payload, {
      ...(chance(0.15) && { apiMode: pick(['responses', 'chatCompletion', 'chat']) }),
      ...(chance(0.15) && { verbosity: 'low' }),
      ...(chance(0.15) && { reasoning: pick([{ effort: 'none' }, { effort: 'low', summary: 'detailed' }, {}]) }),
      ...(chance(0.1) && { text: { verbosity: 'high' } }),
      ...(chance(0.1) && { response_format: pick<any>([{ type: 'json_object' }, { json_schema: { name: 'n', schema: { type: 'object' }, strict: true }, type: 'json_schema' }]) }),
      ...(chance(0.1) && { logprobs: true, top_logprobs: 3 }),
      ...(chance(0.1) && { stream_options: { include_usage: false } }),
      ...(chance(0.05) && { prompt_cache_key: 'mine' }),
      ...(chance(0.05) && { stop: ['x'] }),
      ...(chance(0.05) && { responsesTools: [{ name: 'native', type: 'function' }] }),
      ...(chance(0.1) && { deploymentName: 'prod-endpoint' }),
      ...(chance(0.05) && { responseMode: 'stream' }),
    });
  if (gemini)
    Object.assign(payload, {
      ...(chance(0.3) && { thinkingBudget: pick([-1, 0, 1, 600, 100_000, null]) }),
      ...(chance(0.3) && { thinkingLevel: pick(['minimal', 'low', 'high', '']) }),
      ...(chance(0.2) && { urlContext: true }),
      ...(chance(0.2) && { enabledSearch: true }),
      ...(chance(0.2) && { imageAspectRatio: pick(['auto', '16:9']) }),
      ...(chance(0.2) && { imageResolution: '2K' }),
    });
  if (api === 'bedrock' && model.startsWith('meta') && chance(0.8))
    payload.messages = Array.from({ length: 1 + int(4) }, (_, i) => ({ content: text(), role: ['system', 'user', 'assistant', pick(['user', 'system', 'tool'])][i] }));
  if (api === 'anthropic' && options.toolActivationContext && chance(0.6)) {
    // Every condition of inline tool changes has to hold at once.
    delete payload.enabledSearch;
    delete payload.enabledContextCaching;
    payload.model = pick(models.slice(0, 3));
    route.options = { baseURL: 'https://api.anthropic.com' };
  }
  if (api === 'anchoring') {
    // Tools that are declared where they were activated, on the Responses API.
    if (chance(0.9)) payload.apiMode = 'responses';
    delete payload.enabledSearch;
    delete payload.responsesTools;
    delete options.toolActivationContext;
  }
  if (mapped) route.options.modelIdMapping = { [payload.model]: mapped };
  if (openAI) {
    if (chance(0.1)) route.options.chatCompletion = pick<any>([{ useResponse: true }, { useResponse: false }, { useResponseModels: ['gpt-4', 'grok'] }, {}]);
    if (chance(api === 'anchoring' ? 0.8 : 0.15)) route.options.responsesToolAnchoring = pick(['0', 'additional_tools', 'tool_search', 'x']);
    if (chance(0.1)) route.options.disableToolStream = true;
  }
  if (gemini && chance(0.2)) route.options.safetyBlockThreshold = pick([' off ', 'BLOCK_ONLY_HIGH', 'x']);
  if (vendors) {
    options.sessionId = '00000000-0000-4000-8000-000000000001';
    options.metadata = pick<any>([{ topicId: 'tpc_1' }, { topicId: 'tpc_1' }, { taskId: 'task_1' }, { taskId: 'task_1', topicId: '' }, {}]);
    if (route.apiType === 'openrouter')
      Object.assign(payload, {
        ...(chance(0.3) && { imageAspectRatio: pick(['auto', '16:9']) }),
        ...(chance(0.3) && { imageResolution: pick(['512', '2K']) }),
        ...(chance(0.2) && { thinkingLevel: 'low' }),
        ...(chance(0.1) && { modalities: ['text'] }),
        ...(chance(0.1) && { image_config: { image_size: '4K' } }),
      });
    if (route.apiType === 'cerebras' && chance(0.2)) payload.reasoning_format = 'raw';
    if (chance(0.1)) payload.presence_penalty = pick([-1, 3, null, 0.4]);
  }
  // Vertex AI and Bedrock have credentials of their own.
  if (!routed && !['bedrock', 'vertexai'].includes(route.apiType) && chance(0.01)) route.noKey = true;
  if (route.apiType === 'githubcopilot' && tools?.length && chance(0.05))
    payload.tools = Array.from({ length: pick([128, 129]) }, () => tools[0]);
  if (route.apiType === 'huggingface') payload.top_p = pick([undefined, 0, -1, 0.4, 1, 1.5]);
  if (chance(0.3)) route.options.toolResultAnchoring = pick(['on', 'off', 'TRUE', 'x']);
  if (chance(0.3)) route.options.defaultHeaders = pick<any>([{ 'X-A': '1' }, { 'Anthropic-Beta': 'inline-tools-2026-09-15, b' }, { 'User-Agent': 'custom', 'x-b': '2' }]);
  return {
    v: 1, name: `${vendors ? route.apiType : api}-${index}`, op: 'op_synthetic', seq: index, step: 0, call: 1, kind: 'turn',
    payload, options, route, assets,
    ...(api === 'opencode' && { modelsDev: MODELS_DEV }),
    env: {
      ...Object.fromEntries(set.env.map((name) => [name, chance(name === 'ANTHROPIC_ENABLE_INLINE_TOOLS' ? 0.6 : 0.3) ? pick(ENV_VALUES[name] ?? ['1', '0']) : null])),
      ...set.fixedEnv,
    },
  };
};

const ENV_VALUES: Record<string, string[]> = {
  ANTHROPIC_BETA_HEADERS: ['beta-1', 'beta-1, inline-tools-2026-09-15'],
  ANTHROPIC_ENABLE_INLINE_TOOLS: ['1', '1', '0'],
  ANTHROPIC_MAX_USES: ['3', 'x', ' 5 ', '-1', '2.5', ''],
  AZURE_OPENAI_RESPONSES_TOOL_ANCHORING: ['additional_tools', 'tool_search', '0'],
  DEEPSEEK_TOOL_ANCHORING: ['on', 'off', 'x'],
  OPENAI_RESPONSES_TOOL_ANCHORING: ['additional_tools', 'tool_search', 'off', '1'],
  BAICHUAN_SEARCH_MODE: ['quality_first'],
  QWEN_SEARCH_STRATEGY: ['pro'],
  SPARK_SEARCH_MODE: ['deep'],
  ZHIPU_SEARCH_ENGINE: ['search_pro'],
};

const CLAUDE = [
  'claude-sonnet-5-6', 'claude-opus-5-6', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-sonnet-4-6', 'claude-opus-4-5-20251101',
  'claude-haiku-4-5-20251001', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-mythos-5-1', 'claude-3-5-sonnet-20241022', 'claude-3-7-sonnet-20250219',
  'claude-3-opus-20240229', 'anthropic/claude-opus-4.8', 'us.anthropic.claude-sonnet-5-5-v1:0', 'claude-sonnet-5', 'logical-model', 'claude-opus-5',
];
const GPT = [
  'gpt-5.6', 'gpt-6-astra', 'gpt-6.1-terra', 'gpt-5.5', 'gpt-5.2-pro', 'gpt-5-mini', 'gpt-5', 'gpt-5-chat-latest', 'gpt-5.1-codex', 'openai/gpt-5.6',
  'codex/gpt-5.6', 'gpt-4o', 'gpt-4', 'gpt-4o-search-preview', 'gpt-35-turbo', 'o1', 'o1-mini', 'o1-pro', 'o3', 'o3-mini', 'o4-mini', 'chat-latest',
  'computer-use-preview',
];
// Models relays serve through the generic adapter.
const RELAYED = [
  'deepseek-v4-pro', 'deepseek-flash', 'deepseek-reasoner', 'glm-5.2', 'kimi-k2.6', 'kimi-k3', 'MiniMax-M3', 'claude-opus-4-8', 'claude-sonnet-4-6',
  'grok-4', 'qwen3.8-max', 'logical-model',
];
const GEMINI = [
  'gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-flash-image', 'gemini-2.0-flash-exp', 'gemini-3-pro-preview', 'gemini-3-flash-preview',
  'gemini-3.1-pro-preview', 'gemini-3.1-flash-image', 'gemini-3-pro-image-preview', 'gemini-nano-banana-2.1', 'gemini-nano-banana-3', 'gemini-nano-banana-2', 'nano-banana-pro-preview',
  'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-4-argon', 'gemini-helium', 'gemini-helium-lite', 'gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-pro-latest',
  'gemma-3-27b-it', 'gemma-4-31b-it', 'learnlm-2.0-flash', 'google/gemini-3.1-pro-preview', 'google/gemini-3.1-flash-image', 'models/gemini-3-flash-preview', 'models/gemini-3.1-flash-image', 'projects/p/locations/l/publishers/google/models/gemini-3.1-flash-image',
  'gemini-pro', 'gemini-flash', 'gemini-exp-flash-lite', 'nano-banana', 'learnlm-1.5-pro-experimental', 'gemini-3.4-pro', 'gemini-robotics-er-1.5-preview', 'gemini-2.0-flash-thinking-exp', 'gemini-1.5-pro-002', 'logical-model', 'logical-thinking', 'publishers/google/models/gemini-3-flash-preview',
];
const VISION = ['LLM_VISION_IMAGE_USE_BASE64', 'LLM_VISION_VIDEO_USE_BASE64'];
interface CallSet {
  audio?: boolean;
  env: string[];
  /** Variables the TypeScript code reads once, when it is loaded. */
  fixedEnv?: Record<string, string | null>;
  models: string[];
  routes: any[];
}
const routes = (apiType: string, addresses: (string | undefined)[], options: any[] = [{}]) =>
  ['lobehub', 'lobehub', apiType].flatMap((provider) =>
    addresses.flatMap((baseURL) =>
      options.map((extra) => ({ apiType, options: { ...(baseURL && { baseURL }), ...extra }, provider })),
    ),
  );
const RELAYS = ['https://relay.test/v1', 'https://relay.test/v1/', ' https://relay.test/x ', undefined];
const SDK_TYPES = [{}, {}, {}, { sdkType: 'anthropic' }, { sdkType: 'openai' }];
const MODULE_ENV = { OPENAI_SEARCH_CONTEXT_SIZE: null, OPENAI_SERVICE_TIER_FLEX: null };
const openAISet: CallSet = {
  audio: true, env: [...VISION, 'OPENAI_RESPONSES_TOOL_ANCHORING', 'DEEPSEEK_TOOL_ANCHORING', ...(api === 'anchoring' ? ['AZURE_OPENAI_RESPONSES_TOOL_ANCHORING'] : [])], fixedEnv: MODULE_ENV,
  models: [...GPT, ...RELAYED], routes: routes('openai', ['https://api.openai.com/v1', ...RELAYS]),
};
const SETS: Record<string, CallSet> = {
  'anchoring': { ...openAISet, audio: false, routes: ['openai', 'azureopenai'].flatMap((apiType) => routes(apiType, ['https://r.openai.azure.com', 'https://relay.test/v1'])) },
  'anthropic': {
    env: ['ANTHROPIC_BETA_HEADERS', 'ANTHROPIC_ENABLE_INLINE_TOOLS', 'ANTHROPIC_MAX_USES'],
    models: CLAUDE,
    routes: ['https://api.anthropic.com', 'https://api.anthropic.com/', 'https://relay.test/v1', 'https://relay.test/x/v1/messages/', ' https://relay.test/y ', undefined].map((baseURL) => ({
      apiType: 'anthropic', provider: 'lobehub', options: { ...(baseURL && { baseURL }) },
    })),
  },
  'azure': {
    env: [], models: ['gpt-4o', 'o1', 'o1-mini', 'o3-mini', 'o4-mini', 'DeepSeek-V3', 'Meta-Llama-3.1-70B-Instruct', 'Phi-4'],
    routes: routes('azure', [
      'https://r.services.ai.azure.com/models', 'https://r.services.ai.azure.com/models/', 'https://r.cognitiveservices.azure.com/',
      'https://r.test/openai?x=1', 'https://r.test/models?api-version=2025-01-01', 'https://r.test',
    ]),
  },
  'azureopenai': {
    env: [...VISION, 'AZURE_OPENAI_RESPONSES_TOOL_ANCHORING'], fixedEnv: MODULE_ENV, models: [...GPT, 'prod-gpt-5.4', 'grok-4'],
    routes: routes('azureopenai', ['https://r.openai.azure.com', 'https://r.openai.azure.com/openai/deployments/x?api-version=1', 'https://r.test/p/'], [{}, {}]),
  },
  'bedrock': {
    env: [],
    models: [
      ...CLAUDE.slice(0, 10), 'us.anthropic.claude-sonnet-5-5-v1:0', 'anthropic.claude-3-5-sonnet-20241022-v2:0', 'eu.anthropic.claude-opus-4-8',
      'us.anthropic.claude-haiku-4-5-20251001-v1:0', 'anthropic.claude-v2:1', 'arn:aws:bedrock:us-east-1:1:application-inference-profile/a b',
      'meta.llama3-1-70b-instruct-v1:0', 'meta.llama2-70b-chat-v1', 'logical-model',
    ],
    routes: routes('bedrock', [undefined], [{}, ...['us-west-2', 'eu-central-1', 'cn-north-1', 'us-gov-west-1', 'us-iso-east-1', 'us-isob-east-1', 'eu-isoe-west-1', 'us-isof-south-1', 'eusc-de-east-1', 'mars-1'].map((region) => ({ region }))]),
  },
  'cloudflare': {
    env: [], models: ['@cf/meta/llama-3.1-8b-instruct', '@hf/thebloke/x', '/@cf/a', 'plain', '../up', '@cf/a?b=1', '你 好'],
    routes: ['0123456789abcdef0123456789abcdef', 'https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/run', 'https://gateway.ai.test/v1/0123456789abcdef0123456789abcdef/gw/workers-ai/', 'http://Relay.test:8080/x'].flatMap((baseURLOrAccountID) =>
      ['lobehub', 'cloudflare'].map((provider) => ({ apiType: 'cloudflare', options: { baseURLOrAccountID }, provider })),
    ),
  },
  'deepseek': {
    env: [...VISION, 'DEEPSEEK_TOOL_ANCHORING', 'ANTHROPIC_BETA_HEADERS', 'ANTHROPIC_MAX_USES', 'ANTHROPIC_ENABLE_INLINE_TOOLS'],
    models: ['deepseek-v4-pro', 'deepseek-v4-flash', 'deepseek-flash', 'deepseek/deepseek-flash', 'deepseek-reasoner', 'deepseek-chat'],
    routes: routes('deepseek', ['https://api.deepseek.com/v1', 'https://api.deepseek.com/anthropic', 'https://relay.test/anthropic/', 'https://relay.test/v1/messages', ...RELAYS], SDK_TYPES),
  },
  'google': {
    audio: true, env: [], models: GEMINI,
    routes: routes('google', ['https://generativelanguage.googleapis.com', 'https://relay.test/gemini', 'https://relay.test/gemini/', ' https://Relay.test/x ', undefined]),
  },
  'meta': { env: VISION, models: ['muse-spark', 'gpt-4o'], routes: routes('meta', RELAYS) },
  'minimax': {
    env: [...VISION, 'ANTHROPIC_BETA_HEADERS', 'ANTHROPIC_MAX_USES', 'ANTHROPIC_ENABLE_INLINE_TOOLS'], models: ['MiniMax-M3', 'MiniMax-M4', 'MiniMax-M3.1-Flash', 'MiniMax-M2.7', 'MiniMax-M2', 'unknown'],
    routes: routes('minimax', ['https://api.minimax.io/anthropic', ...RELAYS], SDK_TYPES),
  },
  'moonshot': {
    env: [...VISION, 'ANTHROPIC_BETA_HEADERS', 'ANTHROPIC_MAX_USES', 'ANTHROPIC_ENABLE_INLINE_TOOLS'],
    models: ['kimi-k3', 'moonshotai/kimi-k3.1-turbo', 'kimi-k2.7-code', 'kimi-k2.6', 'kimi-k2.5', 'kimi-k2-thinking', 'kimi-k2-0711-preview', 'kimi-latest', 'moonshot-v1-8k'],
    routes: routes('moonshot', ['https://api.moonshot.cn/anthropic', 'https://relay.test/v1/messages', ...RELAYS], SDK_TYPES),
  },
  'openai': openAISet,
  'openai-flex': { ...openAISet, fixedEnv: { OPENAI_SEARCH_CONTEXT_SIZE: 'low', OPENAI_SERVICE_TIER_FLEX: '1' } },
  'qwen': {
    env: [...VISION, 'QWEN_SEARCH_STRATEGY'],
    models: ['qwen3.8-max', 'qwen3.8-plus', 'qwen3.9-max', 'qwen4-max-preview', 'qwen3-max', 'qwen3-next-thinking', 'qwen-72b-chat', 'qwen-max', 'deepseek-v4-pro', 'glm-5.2', 'qvq-max'],
    routes: routes('qwen', RELAYS),
  },
  'vertexai': {
    audio: true, env: [], models: GEMINI,
    routes: routes('vertexai', [undefined], [{ location: 'us-central1', project: 'p-1' }, { location: 'global', project: 'p-1' }, { project: 'p-1' }, { location: 'eu', project: 'p-1' }]),
  },
  'volcengine': { env: VISION, models: ['deepseek-v4-pro', 'glm-5-2', 'doubao-seed-2', 'Doubao-Seed-2.0-Pro', 'coze-2-2-turbo', 'ep-1', 'gpt-6-astra'], routes: routes('volcengine', RELAYS) },
  'xai': { env: VISION, models: ['grok-4.5', 'grok-3', 'grok-4'], routes: routes('xai', RELAYS) },
  'xiaomimimo': { audio: true, env: VISION, models: ['mimo-v2-pro', 'mimo-v2.5-pro', 'mimo-v2-flash', 'unknown'], routes: routes('xiaomimimo', RELAYS) },
  'zhipu': {
    env: [...VISION, 'ZHIPU_SEARCH_ENGINE'],
    models: ['glm-5.3', 'glm-5.3-flash', 'glm-5.2', 'glm-4.6', 'glm-4.5', 'glm-4v-plus', 'glm-zero-preview', 'glm-4-alltools', 'glm-6', 'unknown'],
    routes: routes('zhipu', ['https://api.fireworks.ai/inference/v1', ...RELAYS]),
  },
};
// Providers users connect with a key of their own. A call set holds several.
const VENDOR_ENV = [...VISION, 'QWEN_SEARCH_STRATEGY', 'SPARK_SEARCH_MODE', 'BAICHUAN_SEARCH_MODE', 'HUNYUAN_ENABLE_SPEED_SEARCH', 'OPENAI_RESPONSES_TOOL_ANCHORING', 'DEEPSEEK_TOOL_ANCHORING', 'ZHIPU_SEARCH_ENGINE', 'OLLAMA_API_KEY', 'ANTHROPIC_BETA_HEADERS', 'ANTHROPIC_ENABLE_INLINE_TOOLS', 'ANTHROPIC_MAX_USES'];
const VENDORS: Record<string, string[]> = {
  gateways: ['aihubmix', 'lobebase', 'newapi', 'opencodecodingplan', 'opencodezen', 'zenmux'],
  opencode: ['opencodecodingplan'],
  others: ['githubcopilot', 'githubcopilot', 'huggingface', 'ollama'],
  subscriptions: ['chatgpt', 'chatgpt', 'supergrok', 'kimicodingplan'],
  vendors: [
    'ai21', 'ai302', 'ai360', 'akashchat', 'antgroup', 'baichuan', 'bailiancodingplan', 'cerebras', 'cohere', 'cometapi', 'fireworksai', 'giteeai', 'github',
    'glmcodingplan', 'groq', 'higress', 'hunyuan', 'infiniai', 'internlm', 'jina', 'lmstudio', 'longcat', 'magpie', 'minimaxcodingplan', 'mistral', 'modelscope',
    'nebius', 'novita', 'nvidia', 'ollamacloud', 'openrouter', 'perplexity', 'ppio', 'qiniu', 'sambanova', 'search1api', 'sensenova', 'siliconcloud', 'spark',
    'stepfun', 'straico', 'streamlake', 'taichu', 'tencentcloud', 'togetherai', 'unsloth', 'upstage', 'v0', 'vercelaigateway', 'vllm', 'volcenginecodingplan',
    'wenxin', 'xinference', 'zeroone',
  ],
};
/** Models whose requests one vendor's code treats in a way of its own. */
const VENDOR_MODELS: Record<string, string[]> = {
  akashchat: ['DeepSeek-V3-1'],
  baichuan: ['Baichuan-M2'],
  cerebras: ['zai-glm-4.7', 'gpt-oss-120b', 'gemma-4-31b-it'],
  chatgpt: ['gpt-5.6-luna', 'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.5', 'gpt-5.6', 'gpt-6-astra'],
  github: ['o1', 'o3-mini', 'xai/grok-3-mini'],
  githubcopilot: ['claude-sonnet-4.6', 'claude-opus-4-8', 'Claude-Haiku', 'gpt-5.6', 'gpt-4.1', 'oswe-vscode', 'o1', 'o3-mini', 'o4-mini', 'gemini-2.5-pro', 'gpt-5-mini'],
  groq: ['qwen/qwen3.6-27b', 'openai/gpt-oss-120b', 'qwen/qwen3-32b', 'deepseek-r1-distill-llama-70b'],
  hunyuan: ['hy3', 'hy3-preview'],
  kimicodingplan: ['k2p5', 'kimi-k2.5', 'kimi-k2-thinking', 'kimi-k2-thinking-turbo'],
  minimaxcodingplan: ['MiniMax-M3', 'MiniMax-M2.7'],
  nvidia: ['z-ai/glm4.7', 'z-ai/glm5', 'qwen/qwen3.5-397b-a17b'],
  opencodecodingplan: ['muse-spark-1.3-contributor', 'kimi-k2.6', 'kimi-k3', 'kimi-k2', 'glm-5.1', 'deepseek-v4-pro', 'MiniMax-M3', 'qwen3.8-max', 'dev-claude', 'dev-responses', 'dev-interleaved'],
  openrouter: ['google/gemini-3.1-flash-image', 'black-forest/flux-2', 'openai/gpt-5.6', 'google/gemini-nano-banana-2'],
  spark: ['spark-x2-flash', 'spark-x2', 'spark-x1.5', '4.0Ultra'],
  vercelaigateway: ['openai/gpt-5.6', 'openai/gpt-4o'],
};
const MODELS_DEV = Object.fromEntries(
  [
    { id: 'dev-claude', provider: { npm: '@ai-sdk/anthropic' } },
    { id: 'dev-responses', provider: { npm: '@ai-sdk/openai' } },
    { id: 'dev-interleaved', interleaved: { field: 'reasoning_content' } },
    { id: 'kimi-k2.6', interleaved: { field: 'reasoning_content' } },
    { id: 'glm-5.1', interleaved: true },
  ].map((model) => [model.id, model]),
);
const catalog: { id: string; providerId: string }[] = VENDORS[api]
  ? JSON.parse(readFileSync(new URL('../pkg/modelbank/catalog.json', import.meta.url), 'utf8'))
  : [];
const GATEWAY_MODELS = [...CLAUDE.slice(0, 6), ...GPT.slice(0, 12), ...RELAYED, 'gemini-3-pro-preview', 'gemini-2.5-flash', 'gemini-3.1-flash-image', 'grok-4.5', 'mimo-v2.5-pro', 'unknown'];
const vendorSet = (vendor: string): CallSet => {
  const listed = catalog.filter(({ providerId }) => providerId === vendor).map(({ id }) => id);
  const special = VENDOR_MODELS[vendor] ?? [];
  const HOSTS = ['http://localhost', 'http://10.0.0.2:11434/', 'https://ollama.com', 'https://Relay.test/x/', 'localhost:11434', '127.0.0.1:11434', 'http://h:80', 'https://h:443/a?b=1'];
  const addresses = vendor === 'ollama' ? HOSTS : vendor === 'huggingface' ? [...RELAYS, 'https://relay.test/v1/chat/completions', 'https://relay.test'] : RELAYS;
  const extra = ({ chatgpt: [{ chatgptAccountId: 'acct_1' }, { chatgptAccountId: 'acct_1' }, {}] } as any)[vendor] ?? [{}];
  return {
    audio: ['ai302', 'groq', 'siliconcloud'].includes(vendor), env: VENDOR_ENV, fixedEnv: MODULE_ENV,
    models: [
      ...Array.from({ length: 4 }, () => special).flat(),
      ...listed,
      ...(api === 'gateways' ? [...GATEWAY_MODELS, ...GATEWAY_MODELS, ...GATEWAY_MODELS] : [pick(GPT), pick(RELAYED), 'logical-model']),
    ],
    routes: [undefined, undefined, ...addresses, ...(api === 'gateways' ? ['https://relay.test/api/v1/', 'https://relay.test/', 'https://relay.test/api', 'https://relay.test/v1beta'] : [])].flatMap((baseURL) =>
      extra.map((more: any) => ({ apiType: vendor, options: { ...(baseURL && { baseURL }), ...more }, provider: vendor })),
    ).concat(vendor === 'huggingface' ? [undefined, RELAYS[0]].map((baseURL) => (
      { apiType: vendor, foreignKey: true, options: { ...(baseURL && { baseURL }) }, provider: vendor }
    )) : []),
  };
};
/** One call of a set that tries every combination instead of drawing some. */
let listed = 0;
const list = ({ payload, options = {}, route, assets = {}, env = MODULE_ENV, ...more }: Record<string, unknown>) =>
  process.stdout.write(JSON.stringify({ v: 1, name: `${api}-${listed}`, op: 'op_synthetic', seq: listed++, step: 0, call: 1, kind: 'turn', payload, options, route, assets, env, ...more }) + '\n');

if (api === 'cache-duration') {
  const messages = [{ content: 'Keep this prefix', role: 'user' }];
  const tools = [{ function: { name: 'read', parameters: { properties: {}, type: 'object' } }, type: 'function' }];
  for (const [apiType, model, options] of [
    ['anthropic', 'claude-sonnet-4-6', { baseURL: 'https://api.anthropic.com' }],
    ['anthropic', 'claude-sonnet-4-6', { baseURL: 'https://relay.test' }],
    ['bedrock', 'us.anthropic.claude-sonnet-4-6', {}],
    ['bedrock', 'anthropic.claude-3-haiku-20240307-v1:0', {}],
  ] as const) {
    for (const contextCachingTTL of ['1h', '5m', undefined])
      for (const effort of ['max', 'high'])
        list({ env: { ...MODULE_ENV, ANTHROPIC_BETA_HEADERS: null, ANTHROPIC_ENABLE_INLINE_TOOLS: null, ANTHROPIC_MAX_USES: null }, payload: { contextCachingTTL, effort, messages, model, tools }, route: { apiType, options, provider: apiType } });
  }
  process.exit(0);
}

/** What of its earlier reasoning a model gets back, by the user's choice. */
if (api === 'thinking') {
  const turn = (message: Record<string, unknown>) => [{ content: 'Hi', role: 'user' }, { role: 'assistant', ...message }];
  const history = [
    { content: 'Hi', reasoning: { content: 'not a reply' }, role: 'user' },
    { content: '', reasoning: { content: 'I look first' }, role: 'assistant', tool_calls: [{ function: { arguments: '{}', name: 'weather' }, id: 'call_1', type: 'function' }] },
    { content: 'Sunny', name: 'weather', role: 'tool', tool_call_id: 'call_1' },
    { content: 'Sun', reasoning: { content: 'inner' }, reasoning_content: 'as it came', role: 'assistant' },
    ...turn({ content: [{ signature: 'sig', thinking: 'signed', type: 'thinking' }, { text: 'Text', type: 'text' }], reasoning: { content: 'signed', signature: 'sig' } }),
    ...turn({ content: [{ signature: 'sig', thinking: 'alone', type: 'thinking' }] }),
    ...turn({ content: [{ signature: 'sig', thinking: 'alone', type: 'thinking' }], reasoning: { content: 'alone' } }),
    ...turn({ content: null, reasoning: { signature: 'sig' } }),
    ...turn({ content: 'Empty', reasoning: { content: '' }, reasoning_content: '' }),
    ...turn({ content: 'As text', reasoning: 'text' }),
    ...turn({ content: 'None' }),
    { content: 'Go on', role: 'user' },
  ];
  const QWEN = ['qwen4-max', 'qwen3.6-plus', 'qwen3.10-max', 'kimi-k2.6', 'kimi-k3', 'my-deployment', ' x/Qwen3.7 ', 'qwen3.5-plus', 'qwen3-max', 'qwen-plus', 'qwq-plus', 'qvq-max', 'kimi-k2.5', 'deepseek-v4-pro', 'glm-5.2', 'MiniMax-M2.5'];
  const GLM = ['glm-5.4', 'glm-5-turbo', 'GLM-4.7-flashx', 'accounts/fireworks/models/glm-5p2', 'my-deployment', 'glm-4.6', 'glm-4.5-air', 'glm-4.6v', 'glm-5v-turbo', 'glm-z1-air', 'glm-6'];
  const relay = 'https://relay.test/v1';
  for (const [apiType, models, options] of [
    ['cerebras', ['zai-glm-4.7', 'gpt-oss-120b', 'gemma-4-31b-it'], {}], ['groq', ['qwen/qwen3.6-27b', 'openai/gpt-oss-120b', 'moonshotai/kimi-k2'], {}],
    ['mistral', ['mistral-medium-3.5', 'magistral-small', 'my-glm'], {}], ['ollama', ['gpt-oss:20b'], { baseURL: 'http://localhost:11434' }],
    ['azure', ['DeepSeek-V3', 'o4-mini'], { baseURL: 'https://r.test/models' }], ['cloudflare', ['@cf/openai/gpt-oss-20b'], { baseURLOrAccountID: '0123456789abcdef0123456789abcdef' }],
    ['qwen', QWEN, { baseURL: relay }], ['bailiancodingplan', QWEN.slice(0, 9), {}],
    ['zhipu', GLM, { baseURL: relay }], ['zhipu', GLM, { baseURL: 'https://api.fireworks.ai/inference/v1' }], ['glmcodingplan', GLM.slice(0, 7), {}],
    ['openai', ['gpt-4o', 'kimi-k3', 'glm-5.4'], { baseURL: relay }], ['minimax', ['MiniMax-M3'], { baseURL: relay }], ['xiaomimimo', ['mimo-v2.5-pro'], {}],
  ] as [string, string[], any][])
    for (const model of models)
      for (const preserveThinking of [undefined, true, false])
        for (const thinking of [undefined, { type: 'enabled' }, { type: 'disabled' }])
          list({ payload: { messages: history, model, preserveThinking, thinking }, route: { apiType, options, provider: apiType }, env: Object.fromEntries([...VENDOR_ENV.map((name) => [name, null]), ...Object.entries(MODULE_ENV)]) });
  process.exit(0);
}

/** When Claude is asked to leave out earlier thinking that no longer matches, by header or in the body. */
if (api === 'binding') {
  const tool = { function: { name: 'weather', parameters: { properties: {}, type: 'object' } }, type: 'function' };
  const reply = (model: string | null, provider: string | null, reasoning: unknown, content: unknown = 'Sun') => [
    { content: 'Hi', role: 'user' }, { content, ...(model && { model }), ...(provider && { provider }), reasoning, role: 'assistant' },
  ];
  const signed = (thinking: string) => ({ content: thinking, signature: `sig-${thinking}` });
  const history = [
    { content: 'You help.', role: 'system' },
    { content: 'Hi', role: 'user' },
    { content: '', model: 'claude-sonnet-5-6', provider: 'anthropic', reasoning: signed('look'), role: 'assistant', tool_calls: [{ function: { arguments: '{}', name: 'weather' }, id: 'call_1', type: 'function' }] },
    { content: 'Sunny', name: 'weather', role: 'tool', tool_call_id: 'call_1' },
    // The user changed the model in between.
    ...reply('gpt-5.6', 'openai', signed('openai')), ...reply('aws-claude-sonnet-5-5', 'newapi', signed('prefixed')), ...reply('Relay/AWS-Claude-Opus-4-8', 'newapi', signed('upper')),
    ...reply('claude-3-5-sonnet-20241022', 'anthropic', signed('old')), ...reply(null, 'bedrock', signed('unnamed')), ...reply(null, 'lobehub', signed('routed')),
    // Several thoughts in one reply, whose signature is withdrawn.
    ...reply('claude-opus-5-6', 'anthropic', { content: 'one two', signature: '' }), ...reply('claude-opus-5-6', 'bedrock', undefined, [{ signature: '', thinking: 'one two', type: 'thinking' }, { text: 'Text', type: 'text' }]),
    ...reply('gpt-5.6', 'openai', undefined, [{ signature: '', thinking: 'other', type: 'thinking' }, { signature: 'sig', thinking: 'other', type: 'thinking' }, { text: 'Text', type: 'text' }]),
    ...reply('claude-opus-5-6', 'anthropic', undefined, [{ signature: 'sig', thinking: 'kept', type: 'thinking' }, { data: 'xx', type: 'redacted_thinking' }]),
    ...reply('claude-opus-5-6', 'anthropic', undefined, [{ signature: '', thinking: 'alone', type: 'thinking' }]),
    { content: 'Go on', role: 'user' },
  ];
  const brief = [{ content: 'Hi', role: 'user' }];
  const THINKING = [undefined, { type: 'adaptive' }, { display: 'summarized', type: 'adaptive' }, { type: 'disabled' }, { budget_tokens: 2048, type: 'enabled' }];
  // Never chosen, chosen, and refused.
  const CHOICES = [{ dropMismatchedThinking: true, preserveThinking: true }, { preserveThinking: true }, { dropMismatchedThinking: true }, { preserveThinking: false }, { dropMismatchedThinking: false }];
  const none = Object.fromEntries([...VENDOR_ENV.map((name) => [name, null]), ...Object.entries(MODULE_ENV)]);
  const official = { baseURL: 'https://api.anthropic.com' };
  const relay = { baseURL: 'https://relay.test/v1' };
  const routes: [string, string, Record<string, unknown>, string[]][] = [
    ['anthropic', 'lobehub', official, ['claude-sonnet-5-6', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-mythos-5-1', 'claude-opus-4-8', 'claude-haiku-4-5-20251001', 'claude-3-7-sonnet-20250219', 'aws-claude-sonnet-5-5']],
    ['anthropic', 'anthropic', relay, ['claude-opus-5-6', 'claude-opus-4-5-20251101']],
    ['bedrock', 'lobehub', {}, ['claude-sonnet-5-6', 'us.anthropic.claude-opus-5-5-v1:0', 'claude-opus-4-8', 'us.anthropic.claude-haiku-4-5-20251001-v1:0']],
    ['bedrock', 'bedrock', {}, ['global.anthropic.claude-fable-5-1-v1:0']],
    ['githubcopilot', 'githubcopilot', {}, ['claude-sonnet-5.6', 'claude-opus-4.8', 'claude-haiku-4.5', 'gpt-5.6', 'gpt-4.1']],
  ];
  for (const [apiType, provider, options, models] of routes)
    for (const model of models)
      for (const thinking of THINKING)
        for (const choice of CHOICES) list({ payload: { messages: CHOICES.indexOf(choice) < 2 && THINKING.indexOf(thinking) % 3 === 0 ? history : brief, model, thinking, tools: [tool], ...choice }, route: { apiType, options, provider }, env: none });

  // What changes `thinking` on the way decides as well.
  const dropping = { dropMismatchedThinking: true, preserveThinking: true };
  for (const [apiType, provider, options, models] of routes)
    for (const model of models.slice(0, 3))
      for (const more of [
        { effort: 'none' }, { effort: 'high' }, { reasoning_effort: 'none' }, { reasoning_effort: 'xhigh' }, { effort: 'max', thinking: { type: 'disabled' } }, { max_tokens: 1000, thinking: { budget_tokens: 2048, type: 'enabled' } },
        { tool_choice: 'required' }, { tool_choice: { function: { name: 'weather' }, type: 'function' } }, { stream: false }, { temperature: 0.5 }, { enabledContextCaching: false }, { thinking: { type: 'enabled' } }, { thinking: null },
        { apiMode: 'chatCompletion' }, { apiMode: 'responses' },
      ])
        list({ payload: { messages: brief, model, tools: [tool], ...dropping, ...more }, route: { apiType, options, provider }, env: none });

  // Beside the betas of the client, of the server and of tools that arrive on the way.
  const { apiType, options, provider } = { apiType: 'anthropic', options: official, provider: 'lobehub' };
  const BETAS = [undefined, 'inline-tools-2026-09-15, b', ' b ,thinking-binding-controls-2026-08-01, c'];
  const added = { ...tool, function: { ...tool.function, name: 'search' } };
  const activated = {
    additions: [{ afterToolCallId: 'call_1', definitionRevisions: { search: stableDigest(added) }, names: ['search'] }],
  };
  for (const beta of BETAS)
    for (const fromEnv of [null, 'beta-1, inline-tools-2026-09-15', 'thinking-binding-controls-2026-08-01,beta-1'])
      for (const inline of [null, '1'])
        for (const choice of [dropping, { preserveThinking: true }])
          for (const thinking of [undefined, { type: 'disabled' }])
            for (const [type, id, more] of [[apiType, provider, options], ['bedrock', 'lobehub', {}], ['githubcopilot', 'githubcopilot', {}]] as [string, string, any][])
              list({
                env: { ...none, ANTHROPIC_BETA_HEADERS: fromEnv, ANTHROPIC_ENABLE_INLINE_TOOLS: inline },
                options: { toolActivationContext: activated },
                payload: { messages: history.slice(0, 4), model: type === 'githubcopilot' ? 'claude-sonnet-5.6' : 'claude-sonnet-5-6', thinking, tools: [tool, added], ...choice },
                route: { apiType: type, options: { ...more, ...(beta && { defaultHeaders: { 'Anthropic-Beta': beta } }) }, provider: id },
              });

  // The other ways to a model never send the choice itself.
  for (const [apiType, model, options, more] of [
    ['openai', 'claude-sonnet-5-6', relay, {}], ['openai', 'gpt-5.5', relay, { apiMode: 'responses' }], ['azureopenai', 'gpt-4o', { baseURL: 'https://r.openai.azure.com' }, {}],
    ['azureopenai', 'gpt-5.5', { baseURL: 'https://r.openai.azure.com' }, { apiMode: 'responses' }], ['azure', 'DeepSeek-V3', { baseURL: 'https://r.test/models' }, {}],
    ['cloudflare', '@cf/openai/gpt-oss-20b', { baseURLOrAccountID: '0123456789abcdef0123456789abcdef' }, {}], ['google', 'gemini-3-pro-preview', {}, {}], ['openrouter', 'anthropic/claude-sonnet-5.6', {}, {}], ['newapi', 'claude-sonnet-5-6', relay, {}],
    ['newapi', 'aws-claude-sonnet-5-5', relay, {}], ['aihubmix', 'claude-sonnet-5-6', {}, {}], ['zenmux', 'anthropic/claude-sonnet-5.6', {}, {}], ['opencodezen', 'claude-sonnet-5-6', {}, {}], ['vercelaigateway', 'anthropic/claude-sonnet-5.6', {}, {}],
    ['deepseek', 'deepseek-v4-pro', { baseURL: 'https://api.deepseek.com/anthropic', sdkType: 'anthropic' }, {}], ['minimax', 'MiniMax-M3', { baseURL: 'https://api.minimax.io/anthropic', sdkType: 'anthropic' }, {}], ['ollama', 'gpt-oss:20b', { baseURL: 'http://localhost:11434' }, {}],
    ['huggingface', 'gpt-oss', relay, {}], ['volcengine', 'glm-5-2', relay, {}], ['qwen', 'qwen4-max', relay, {}], ['chatgpt', 'gpt-5.5', {}, {}], ['minimaxcodingplan', 'MiniMax-M3', {}, {}], ['kimicodingplan', 'k2p5', {}, {}],
  ] as [string, string, any, any][])
    for (const thinking of [undefined, { type: 'adaptive' }, { type: 'disabled' }])
      list({ payload: { messages: history, model, thinking, tools: [tool], ...dropping, ...more }, options: { sessionId: '00000000-0000-4000-8000-000000000000' }, route: { apiType, options, provider: apiType }, env: none });
  process.exit(0);
}

/** Which tools cannot be strict, where a tool is declared by the call that activated it. */
if (api === 'strict') {
  const names = { items: { type: 'string' }, type: 'array' };
  const schemas: Record<string, unknown> = {
    plain: { properties: { names }, type: 'object' }, unique: { properties: { names: { ...names, uniqueItems: true } }, type: 'object' }, off: { properties: { names: { ...names, uniqueItems: false } }, type: 'object' },
    deep: { properties: { a: { items: { properties: { b: { ...names, uniqueItems: true } }, type: 'object' }, type: 'array' } }, type: 'object' }, argument: { properties: { uniqueItems: { type: 'boolean' } }, type: 'object' },
    defined: { $defs: { x: { ...names, uniqueItems: true } }, properties: { a: { $ref: '#/$defs/x' } }, type: 'object' }, choice: { anyOf: [{ uniqueItems: true }], type: 'object' }, required: { dependentRequired: { a: ['b'] }, type: 'object' },
  };
  for (const [apiType, baseURL] of [['openai', 'https://api.openai.com/v1'], ['openai', 'https://relay.test/v1'], ['azureopenai', 'https://r.openai.azure.com']])
    for (const anchoring of ['additional_tools', 'tool_search', undefined])
      for (const [name, parameters] of Object.entries(schemas)) {
        const added = { function: { description: 'x', name, parameters }, type: 'function' };
        const messages = [
          { content: 'Hi', role: 'user' }, { content: '', role: 'assistant', tool_calls: [{ function: { arguments: '{}', name: 'activate' }, id: 'call_1', type: 'function' }] },
          { content: 'Activated', name: 'activate', role: 'tool', tool_call_id: 'call_1', toolsAdded: [name] }, { content: 'Go on', role: 'user' },
        ];
        list({
          payload: { apiMode: 'responses', messages, model: 'gpt-5.6', tools: [{ function: { name: 'activate', parameters: { properties: {}, type: 'object' } }, type: 'function' }, added] },
          route: { apiType, options: { baseURL, responsesToolAnchoring: anchoring }, provider: 'lobehub' },
          env: { ...Object.fromEntries(VENDOR_ENV.map((key) => [key, null])), AZURE_OPENAI_RESPONSES_TOOL_ANCHORING: null, ...MODULE_ENV },
        });
      }
  process.exit(0);
}

const SLOW = 'Fetch failed: The operation was aborted.';
/** The request after the upstream could not load the images of the first one. */
if (api === 'resends') {
  const [png, webp, large, none] = ['fcf53cae', 'f596f1b0', '657661af', 'e3b0c442'].map((start) => manifest.find(({ blob }) => blob.startsWith(start))!);
  const at = (name: string) => `https://files.test/${name}`;
  const assets = {
    [at('a.png')]: { source: { blob: png.blob, mimeType: 'image/png' } },
    [at('b')]: { source: { blob: webp.blob, mimeType: '' } },
    [at('large.png')]: { sent: large.sent, source: { blob: large.blob, mimeType: 'image/png' } },
    [at('empty.png')]: { source: { blob: none.blob, mimeType: 'image/png' } },
    [at('gone.png')]: { gone: true }, [at('huge.png')]: { large: true }, [at('slow.png')]: { error: SLOW }, 'https://': { gone: true },
  };
  const picture = (url: string, more = {}) => ({ image_url: { url, ...more }, type: 'image_url' });
  const embedded = `data:image/png;base64,${readFileSync(path.join(blobs, png.blob)).toString('base64')}`;
  const history = [
    { content: [{ text: 'Look', type: 'text' }, picture(at('a.png'), { detail: 'high' }), picture(at('gone.png')), picture(embedded)], role: 'user' },
    { content: '', role: 'assistant', tool_calls: [{ function: { arguments: '{}', name: 'draw' }, id: 'call_1', type: 'function' }] },
    { content: [{ text: 'Drawn', type: 'text' }, picture(at('b'))], name: 'draw', role: 'tool', tool_call_id: 'call_1' },
    { content: [picture(at('a.png'))], name: 'draw', role: 'tool', tool_call_id: 'orphan' },
    { content: [picture(at('large.png')), picture(at('huge.png')), picture(at('slow.png')), picture(at('empty.png')), picture('https://'), picture('blob:https://files.test/1')], role: 'user' },
  ];
  const stories = [history, history.slice(1, 3), [{ content: [picture(embedded)], role: 'user' }], [{ content: at('a.png'), role: 'user' }], [{ content: [picture('HTTPS://files.test/none.png')], role: 'user' }]];
  const refusals = [
    `.messages[0].content[1]: Failed to download image from ${at('a.png')}`, 'Remote image URLs are not supported', 'Unable to download content from the provided URL before the timeout. Try again.',
    'Refused: send a safe HTTPS URL or a small data:image payload', 'Send a safe HTTPS URL\nor a small data:image payload', 'Invalid image data',
  ];
  const relay = 'https://relay.test/v1';
  for (const [apiType, provider, model, options, more] of [
    ['openai', 'lobehub', 'gpt-4o', { baseURL: relay }, {}], ['openai', 'openai', 'gpt-5.5', { baseURL: relay }, { apiMode: 'responses' }], ['azureopenai', 'lobehub', 'gpt-4o', { baseURL: 'https://r.openai.azure.com' }, {}],
    ['deepseek', 'lobehub', 'deepseek-v4-pro', { baseURL: relay }, {}], ['deepseek', 'deepseek', 'deepseek-v4-pro', { baseURL: relay, sdkType: 'anthropic' }, {}], ['chatgpt', 'chatgpt', 'gpt-5.5', {}, {}],
    ['zhipu', 'zhipu', 'glm-5v-turbo', { baseURL: relay }, {}], ['newapi', 'newapi', 'gpt-4o', { baseURL: relay }, {}], ['groq', 'groq', 'openai/gpt-oss-120b', {}, {}],
  ] as [string, string, string, any, any][])
    for (const messages of stories)
      for (const refusal of refusals)
        for (const inlined of apiType === 'openai' ? [null, '1'] : [null])
          // Some channels load the images themselves, and a file that is not there ends that call.
          if (!inlined || messages !== history)
            list({
              assets: { ...assets, 'HTTPS://files.test/none.png': { gone: true } }, options: { sessionId: '00000000-0000-4000-8000-000000000000' }, payload: { messages, model, ...more }, refusal, route: { apiType, options, provider },
              env: { ...Object.fromEntries(VENDOR_ENV.map((name) => [name, null])), ...MODULE_ENV, LLM_VISION_IMAGE_USE_BASE64: inlined },
            });
  process.exit(0);
}
/** Files that do not arrive: the page of an error, no answer, none in time, or too much of one. */
if (api === 'pages') {
  const [png, wav, mp4] = ['image/png', 'audio/wav', 'video/mp4'].map((type) => [...manifest, ...others].find(({ mimeType }) => mimeType === type)!);
  const files: Record<string, any> = { audio_url: wav, image_url: png, video_url: mp4 };
  for (const [apiType, provider, model, options, env] of [
    ['anthropic', 'lobehub', 'claude-sonnet-4-5', {}, {}], ['anthropic', 'anthropic', 'claude-sonnet-5-6', {}, {}], ['bedrock', 'lobehub', 'claude-sonnet-4-5', { region: 'us-east-1' }, {}],
    ['google', 'lobehub', 'gemini-2.5-pro', {}, {}], ['google', 'google', 'gemini-3-pro-preview', {}, {}], ['openai', 'lobehub', 'gpt-4o', {}, {}], ['openai', 'lobehub', 'gpt-4o', {}, { LLM_VISION_IMAGE_USE_BASE64: '1' }], ['openai', 'openai', 'gpt-4o-audio-preview', {}, {}],
    ['moonshot', 'moonshot', 'kimi-k2.5', {}, {}], ['minimax', 'minimax', 'MiniMax-M2', {}, {}], ['minimax', 'minimax', 'MiniMax-M3', { baseURL: 'https://api.minimax.io/anthropic', sdkType: 'anthropic' }, {}],
    ['deepseek', 'deepseek', 'deepseek-v4-pro', { baseURL: 'https://api.deepseek.com/anthropic', sdkType: 'anthropic' }, {}], ['moonshot', 'moonshot', 'kimi-k2.5', { baseURL: 'https://api.moonshot.ai/anthropic', sdkType: 'anthropic' }, {}], ['kimicodingplan', 'kimicodingplan', 'kimi-k2.5', {}, {}],
    ['zhipu', 'zhipu', 'glm-5v-turbo', {}, {}], ['qwen', 'qwen', 'qwen3-omni-flash', {}, {}], ['ollama', 'ollama', 'llava', { baseURL: 'http://127.0.0.1:11434' }, {}], ['openrouter', 'openrouter', 'google/gemini-2.5-pro', {}, {}],
    ['githubcopilot', 'githubcopilot', 'gpt-4o', {}, {}], ['githubcopilot', 'githubcopilot', 'claude-sonnet-4.5', {}, {}], ['vertexai', 'lobehub', 'gemini-2.5-pro', { project: 'p', region: 'global' }, {}], ['azureopenai', 'lobehub', 'gpt-4o', { baseURL: 'https://r.openai.azure.com' }, { LLM_VISION_IMAGE_USE_BASE64: '1' }],
    ['openai', 'openai', 'gpt-5.5', {}, { LLM_VISION_IMAGE_USE_BASE64: '1', LLM_VISION_VIDEO_USE_BASE64: '1' }], ['cloudflare', 'cloudflare', '@cf/meta/llama-3.2-11b-vision-instruct', { baseURLOrAccountID: 'account' }, {}], ['groq', 'groq', 'llava', {}, { LLM_VISION_VIDEO_USE_BASE64: '1' }],
  ] as [string, string, string, any, any][])
    for (const type of Object.keys(files))
      for (const state of [{}, { status: 403 }, { status: 404 }, { status: 503 }, { error: 'Fetch failed: request to https://files.test failed' }, { error: SLOW }, { large: true }]) {
        // The runtime remembers the files it got.
        const { blob, mimeType } = files[type], url = `https://files.test/${listed}`;
        list({
          assets: { [url]: { head: null, source: { blob, mimeType }, ...state } },
          payload: { messages: [{ content: [{ text: 'Look', type: 'text' }, { type, [type]: { url } }], role: 'user' }], model }, route: { apiType, options, provider },
          env: { ...Object.fromEntries(VENDOR_ENV.map((name) => [name, null])), LLM_VISION_IMAGE_USE_BASE64: null, LLM_VISION_VIDEO_USE_BASE64: null, ...MODULE_ENV, ...env },
        });
      }
  process.exit(0);
}
/** How a request says that a model must not think, by the model that gets it. */
if (api === 'efforts') {
  const mapped = { 'gpt-5.5': 'hy3', 'hy3': 'ep-1', 'hy4-flash': 'tencent/hy3', 'my-model': 'HY4-flash' };
  const models = ['hy3', 'hy4-flash', 'Hy3-preview', 'tencent/hy3', 'hy-3', 'deepseek-v4-pro', 'gpt-5.5', 'my-model'];
  for (const [apiType, provider] of [['openai', 'lobehub'], ['hunyuan', 'hunyuan'], ['openrouter', 'openrouter'], ['newapi', 'newapi']])
    for (const model of models)
      for (const modelIdMapping of [undefined, mapped])
        for (const apiMode of [undefined, 'responses'])
          for (const reasoning_effort of ['none', 'high', undefined]) {
            const payload = { apiMode, messages: [{ content: 'Hello', role: 'user' }], model, reasoning_effort };
            const route = { apiType, options: { baseURL: 'https://relay.test/v1', modelIdMapping }, provider };
            list({ payload, route });
          }
  process.exit(0);
}
const vendors = VENDORS[api];
let set = SETS[api];
if (!set && !vendors) throw new Error(`unknown call set ${api}`);
let gemini = api === 'google' || api === 'vertexai';
const openAI = api !== 'anthropic' && api !== 'bedrock';
for (let i = 0; i < Number(count); i++) {
  if (vendors) set = vendorSet(vendors[i % vendors.length]);
  process.stdout.write(JSON.stringify(makeCall(i, set.models, set.routes)) + '\n');
}
