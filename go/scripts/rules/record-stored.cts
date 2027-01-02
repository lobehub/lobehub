/** The forms an error is kept in: the run's, the message's and a thread's. */
const { chance, int, load, loadInternals, maybe, pick, record, rounds } = require('./kit.cts');

const { CLI_FAILURE_TEXT } = loadInternals('packages/heterogeneous-agents/src/errors/cliFailureText.ts', ['CLI_FAILURE_TEXT']);
const { CODE_ALIASES, ERROR_CODE_SPECS } = loadInternals('packages/model-runtime/src/errors/specs.ts', ['CODE_ALIASES', 'ERROR_CODE_SPECS']);
const { getErrorMessage } = loadInternals('packages/agent-runtime/src/executors/compressContext.ts', ['getErrorMessage']);
const { ERROR_PATTERNS } = load('packages/model-runtime/src/errors/patterns.ts');
const { ModelEmptyError } = load('packages/model-runtime/src/errors/modelEmptyCompletion.ts');
const { ModelRefusalError } = load('packages/model-runtime/src/errors/modelRefusal.ts');
const { createStreamExecutionError } = load('packages/model-runtime/src/errors/streamExecutionError.ts');
const { HETERO_ERROR_SPECS } = load('packages/heterogeneous-agents/src/errors/specs.ts');
const { classifyCliMessageError } = load('packages/heterogeneous-agents/src/errors/classifyCliMessageError.ts');
const { ChatErrorType, LOCAL_HETEROGENEOUS_AGENT_TYPES } = load('packages/types/src/index.ts');
const { formatErrorForState } = load('apps/server/src/modules/AgentRuntime/formatErrorForState.ts');
const { formatErrorForMetadata } = load('apps/server/src/services/agentRuntime/AgentRuntimeService/utils.ts');
const { hookDispatcher } = load('apps/server/src/services/agentRuntime/hooks/index.ts');
const { CompletionLifecycle } = load('apps/server/src/services/agentRuntime/CompletionLifecycle/index.ts');

// Every type an Error can have by inheritance; any other name is assigned.
const NATIVE: Record<string, any> = { Error, RangeError, SyntaxError, TypeError };
const revive = (error: any) => {
  if (!error?.exception) return error;
  const { message, stack, ...rest } = error.exception;
  const native = NATIVE[rest.name ?? 'Error'];
  if (native) delete rest.name;
  const thrown = Object.assign(new (native ?? Error)(message ?? ''), rest);
  // Go has no stack of its own, and this one would name local files.
  thrown.stack = stack;
  return thrown;
};
/** An Error as the vectors write it. */
const describe = (error: any) => ({ exception: { ...error, message: error.message, name: error.name } });

// The lifecycle, with everything but the error of the message taken out.
hookDispatcher.dispatch = async () => {};
hookDispatcher.unregister = () => {};
// The work it leaves for later finds no database, and says so each time.
console.error = () => {};
const written = async (error: unknown) => {
  let value: any;
  const lifecycle: any = new CompletionLifecycle({}, 'user');
  lifecycle.persistCompletion = async () => ({});
  lifecycle.resolveErrorMessageId = async () => 'message';
  lifecycle.messageModel = { update: async (_id: string, row: any) => (value = row) };
  await lifecycle.dispatchHooks('op', { error, host: { hooks: [] }, metadata: {}, status: 'error' }, 'error');
  if (!value) throw new Error('the lifecycle wrote no error');
  return value.error;
};
const store = (error: any) => record('stored', { error }, (input: any) => formatErrorForState(revive(input.error)));
const both = async (error: any) => {
  await store(error);
  // An empty error leaves the message alone.
  if (error) await record('message', { error }, (input: any) => written(revive(input.error)));
};
const storedForm = (error: any) => JSON.parse(JSON.stringify(formatErrorForState(revive(JSON.parse(JSON.stringify(error ?? null))))));
const all = async (error: any) => {
  await both(error);
  await record('text', { error }, (input: any) => getErrorMessage(revive(input.error)));
  await record('thread', { error }, (input: any) => formatErrorForMetadata(revive(input.error)));
  // What a run stores may pass here again.
  await both(storedForm(error));
};
const real = async (error: any) => {
  error.stack = undefined;
  const text = JSON.stringify(describe(error));
  if (JSON.stringify(formatErrorForState(error)) !== JSON.stringify(formatErrorForState(revive(JSON.parse(text))))) throw new Error(`the vectors cannot hold ${text}`);
  await all(JSON.parse(text));
};

const REFINABLE = ['ProviderBizError', 'AgentRuntimeError', 'UpstreamHttpError', 'HeteroAgentRuntimeError'];
const TYPES = [...new Set([...Object.keys(ERROR_CODE_SPECS), ...Object.keys(CODE_ALIASES), 'HeteroAgentRuntimeError', ...Object.values(ChatErrorType) as unknown[]])];
const TEXTS: string[] = ERROR_PATTERNS.flatMap(({ match }: any) => (match.kind === 'substring' ? [match.value] : []));
const STATUSES = [0, 200, 400, 401, 402, 403, 404, 413, 422, 429, 429.5, 499, 499.5, 500, 503, 599, 600];
const PLAIN = ['boom', '', ' ', '\n', 'error', 'Error', 'Budget exceeded', 'This model is Available on Paid Plans Only.', '429 status code (no body)', ' 503 Service temporarily unavailable', '\u00a0402', '4290 items', 'got 429', '500', '404x', '600', '[object Object]', 'Requested model abc is not supported', 'Requested model a\u2028b not supported', 'FAILED to buffer the request body', 'failed to buffer request body', 'faİled to buffer reque\u017ft body', '余额不足', '😀'];
const QUOTAS = [
  "You've hit your limit", 'you have hit your limit', "youve hit your limit · resets 6:30pm (Asia/Shanghai)", "You've hit your session limit · resets 6:30pm", "You've hit your weekly limit · resets Jul 3 at 1pm", "You've reached your weekly (7-day) usage limit. Your quota will reset when the current 7-day window ends", "You've reached your Pro limit", "You've reached your Pro limit. It renews tomorrow", `You've reached your ${'x'.repeat(41)} limit`, 'Run /usage-credits to continue', 'Run /usage-credits or wait until it resets', 'Individual quota reached. Resets in 28m39s.', 'third-party quota reached', 'Usage limit reached', '5-hour limit reached', 'five hour limit reached', 'seven-day limit reached',
  'API Error: Request rejected (429) · [1234][已达到 5 小时使用上限，2026-06-19 22:00:00 后可继续使用。]', '已达到每周使用上限', '已达到 7 天使用上限，额度将于明天重置', '达到使用上限。请等待额度刷新', "You've reached your limit 额度。重置", 'Server is temporarily limiting requests (not your usage limit) · Rate limited', 'not your usage limit: limit reached', 'rate limited', '429 Too Many Requests', "You've hit your\nlimit", "You've reached your a\u2028limit", 'delimit reached', 'please login', 'Not logged in · Please run /login', '401 authentication_error', 'spawn claude ENOENT',
  ...['2026-12-21T07:23:20Z', 'at 2026-12-21t07:23:20.9z', '2026-12-21T07:23+0800', '2026-12-21T24:00:00+08:00', '2026-02-30T07:23:20Z', '2026-02-32T07:23:20Z', '2026-12-21T07:23:20+08:60', '1970-01-01T00:00:00Z', '2026-12-21 07:23:20'].map((at) => `Usage limit reached. It resets ${at}`),
  "You've hit your weekly limit. Reset 2026-12-21T07:23:20Z", 'You’ve hit your weekly limit. Reset 2026-12-21T07:23:20Z', 'You’ve reached your monthly limit', 'credit limit exceeded', 'Your spending limit covers only x', 'Run /usage-credits. Resets 2026-12-21T07:23:20Z',
  "API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later.",
  "This request would exceed your organization's rate limit of 30,000 input tokens per minute.",
];
/** What a CLI says of a failure, one text for each expression, and texts that nearly fit. */
const FAILURES = [
  'No API key for provider route x', 'ACP request failed (authenticate): x', 'Not logged in', 'knot logged in', 'Missing environment variable: `OPENAI_API_KEY`', 'missing environment variable: TOKENS',
  "There's an issue with the selected model (x)", 'x is not supported when using Codex with a ChatGPT account', 'session is not resumable: 1', '--resume requires a valid session ID',
  'Error: spawn codex ENOENT', 'spawn ENOENT', 'SPAWN codex ENOENT', 'ACP request timed out: session/new', 'getaddrinfo ENOTFOUND x', 'fetch failed', 'x\nTypeError: fetch failed\ny', 'x fetch failed', 'Connection error, send a message to continue retrying',
  'stream disconnected before completion: empty response', 'connect ECONNREFUSED 1', 'RPC produced no events for 5ms', 'exceeded retry limit, last status: 429 Too Many Requests', 'exceeded retry limit, last status: 4290', 'codex exited unexpectedly (code 1)', 'codex exited unexpectedly (code 1): not logged in',
  'Claude Code could not authenticate. Sign in again', 'could not authenticate.', 'x\nModel unavailable: a/b', 'x Model unavailable: a/b', 'no rollout found for thread id 0', 'Codex CLI was not found', 'TRAE CLI was not found. Install it and make sure it runs', 'x was not found. Install it and make sure', 'x\nWorking directory does not exist: /a', 'the Working directory does not exist: /a',
  'x requires a newer version of Codex', 'Cannot verify Pi version. Pi >= 0.80.5 is required', 'x\nPi >= 0.80.5 (stable) is required', 'Pi >= 0.80.5 is required', 'read ECONNRESET', 'xECONNRESET', 'API Error: Unable to connect to API (ConnectionRefused)', 'stream closed before response.completed', 'x\nReconnecting... 5/5', 'x Reconnecting... 5/5',
  'API Error: Repeated 529 Overloaded errors', 'API Error: 503 upstream unavailable', 'API Error: 5031', 'Selected model is at capacity. Try another',
];
for (const { kind, patterns } of CLI_FAILURE_TEXT) for (const re of patterns) if (!FAILURES.some((text) => re.test(text))) throw new Error(`no text fits ${re} of ${kind}`);
const MESSAGES = [...PLAIN, ...TEXTS.filter((_, i) => i % 9 === 0), ...QUOTAS.slice(0, 6)];
const QUOTA_CODES = ['insufficient_quota', 'insufficient_user_quota'];
const CODES = [...QUOTA_CODES, 'rate_limit_exceeded', 'RateLimitExceeded', 'PipelineError', 'auth_required', 'ENOENT', '', 429, null];
const BUDGET = { availableCredits: 1.5, budgetTypeAtError: 'workspace', requiredCredits: 20, shortfallCredits: 18.5 };
const VENDORS = [...new Set(ERROR_PATTERNS.flatMap(({ provider }: any) => provider ?? [])), 'openai', 'lobehub', '', 5, null];
// A reference names the failure of the type it was stamped for.
const REFS = ['E1001', 'H9002', '', null];
const layer = (depth: number): any => ({
  ...maybe({ message: () => (chance(0.05) ? pick([5, null, { a: 1 }]) : pick(MESSAGES)) }, 0.5),
  ...maybe({ code: () => pick(CODES), status: () => pick([...STATUSES, '429']), statusCode: () => pick(STATUSES), provider: () => pick(VENDORS), budget: () => pick([BUDGET, null]), reason: () => pick(['frozen', 'not_onboarded', '', 1]), tier: () => pick(['max', '', 1]), traceId: () => 'trace', type: () => pick(['invalid_request_error', 'error']), 7: () => 'seven' }, 0.12),
  ...(depth > 0 && chance(0.5) ? { [pick(['error', 'error', 'body', '_responseBody'])]: pick([() => layer(depth - 1), () => layer(depth - 1), () => pick(MESSAGES), () => null, () => [1]])() } : {}),
});
const kinds = () => pick([pick(TYPES), pick(REFINABLE), pick(REFINABLE), 'RateLimitExceeded', 'QuotaLimitReached', 403, '403', 500, '500', 'Nothing', '', 0]);
const shell = () => {
  const type = maybe({ errorType: kinds, type: kinds }, 0.45);
  const top = { ...layer(2), ...maybe({ body: () => layer(2), _responseBody: () => layer(1), error: () => layer(2) }, 0.3), ...maybe({ errorRef: () => pick(REFS) }, 0.1), ...type };
  // JavaScript fails on a general type whose message is not text.
  if (!('errorType' in type) && [...REFINABLE, '500'].includes(String(type.type)) && top.message && typeof top.message !== 'string') delete top.message;
  return Object.fromEntries(Object.entries(top).sort(() => (chance(0.3) ? 1 : -1)));
};
const agent = () => {
  const body = {
    agentType: pick([...LOCAL_HETEROGENEOUS_AGENT_TYPES, 'claude-code', 'codex', 'claude-code', 'codex', 'deepseek-harness', 'hermes', 'unknown', 5]),
    ...maybe({ code: () => pick(['auth_required', 'cli_not_found', 'overloaded', 'rate_limit', 'working_directory_not_found', 'other', 5, null, ...Object.keys(HETERO_ERROR_SPECS)]), details: () => pick([{ kind: pick([...Object.keys(HETERO_ERROR_SPECS), 'other', 5]), extra: 1 }, { extra: 1 }, 'text']), message: () => pick([...QUOTAS, 5]), stderr: () => pick([...QUOTAS, ...FAILURES]), error: () => pick([...QUOTAS, { message: pick(QUOTAS) }]), rateLimitInfo: () => pick([{ resetsAt: 1_800_000_000, status: 'rejected' }, null]), clearEchoedContent: () => false }, 0.35),
  };
  return pick([() => body, () => ({ body, type: pick(['AgentRuntimeError', 'HeteroAgentRuntimeError']), message: pick(QUOTAS) }), () => ({ message: pick(QUOTAS), body, type: pick(['ProviderBizError', 'Nothing', 403]) }), () => ({ _responseBody: body, errorType: 'AgentRuntimeError' }), () => ({ exception: { message: pick(QUOTAS), name: 'Error', _responseBody: body } })])();
};
/** What an Error names as the one behind it. */
const CAUSES = [{ code: 'ECONNRESET', message: 'read ECONNRESET', name: 'Error' }, { code: 5, detail: 'x' }, { message: 'a'.repeat(301) }, { message: '', name: 'Error' }, { code: true, message: 5 }, { name: 'Error' }, {}, ['a'], 'text', null];
const exception = () => {
  const { message, ...fields } = shell() as any;
  return { exception: { ...maybe({ name: () => pick(['Error', 'TypeError', 'AbortError', 'PipelineError', 'ModelEmptyError']), stack: () => `Error: x\n    at step (${'a/'.repeat(int(3) * 400)}file.js:1:2)`, diagnostics: () => ({ contentLength: 0 }), cause: () => pick(CAUSES) }, 0.3), ...fields, message: typeof message === 'string' ? message : 'boom' } };
};

(async () => {
  for (const error of [null, undefined, '', ' ', 'boom', 'error', 0, 5, true, false, [], ['a', 'b'], {}, { a: 1 }, ...PLAIN, ...QUOTAS]) await all(error);
  for (const type of TYPES) for (const error of [{ errorType: type }, { type }, { code: type, message: 'x' }, { errorType: type, error: { message: 'x', status: 429 }, provider: 'openai' }, { type, message: 'boom', body: { error: { message: 'inner' } } }, { exception: { message: 'boom', errorType: type } }]) await all(error);
  for (const message of TEXTS) for (const type of [...REFINABLE, 500, 'Nothing']) {
    await store({ message, type });
    if (type === 'ProviderBizError') await store({ message: message.toUpperCase(), type });
  }
  // One text that fits each expression, or nearly does.
  for (const message of [
    'insufficient credits', 'x INSUFFICIENT CREDITS.', 'insufficient creditsx', 'Headers: "Bearer a\nb" is an invalid header value', 'Forebearer b is an invalid header value', '仅支持官方 Codex 客户端', '仅支持。客户端', `仅支持${'x'.repeat(40)}客户端`, `仅支持${'x'.repeat(41)}客户端`,
    '当前分组 vip 下不支持模型 x', '当前分组\n不支持模型', 'The Model x is banned', 'model a.b is banned', "model 'gpt-9' not found", 'Model `gpt-9` not found', `model "gpt-9' not found`, 'model "a\nb" not found', `model "${'x'.repeat(121)}" not found`,
    '404 The model x has been deprecated', '410 gone: no longer\navailable', '410 no longer available', '404 This endpoint is retired', '400 The parameter is deprecated', '4041 deprecated', 'Unsupported model x', 'unsupported model parameter', 'unsupported model  Settings', 'unsupported model settled',
    '404 status code (no body)', '410 status code (no body)', 'The service x is temporarily unavailable', 'model a.b is temporarily unavailable', '424 Failed Dependency', '4244 failed dependency', 'Jailbreak attempt detected', '<html><title>404 Not Found</title>\n<center>nginx</center>', '<title>404 Not Found</title> openresty',
    'Failed to download file: HTTP 403', 'failed to download files', 'send a safe HTTPS URL or a small data:image payload', 'HTTPS URL\ndata:image', 'Fetch failed: The operation was aborted.',
  ]) for (const type of REFINABLE) for (const vendor of ['openai', 'nvidia']) await store({ error: { message }, errorType: type, provider: vendor });
  // Some words say nothing of a user's mistake when they come from LobeHub's own provider.
  const own = [
    '404 The Stealth Example testing period\nhas ended', '404 Stealth', 'the model is not found', 'amodel is not found', '404 0 endpoints out of 12 requested', "400 Invalid 'tools': array too long", '400 At most 8 image(s) may be provided in one', '{"code":413,"status":"Payload Too Large"}', '{"code": 413,\n"status": "Payload Too Large"}', 'status=413', 'status=4130',
    'error code: 524', 'error code: 5240', '405 Not Allowed</title>\n<center>nginx</center>', 'Prompt tokens (131000) leave less than 1024 tokens', 'Prompt tokens (1) exceed the model context window', 'Working directory does not exist: /a', 'x does not exist',
    ...ERROR_PATTERNS.flatMap(({ exceptProvider, match }: any) => (exceptProvider && match.kind === 'substring' ? [match.value] : [])),
  ];
  for (const { exceptProvider, match } of ERROR_PATTERNS) if (exceptProvider && match.kind === 'regex' && !own.some((text) => match.value.test(text))) throw new Error(`no text fits ${match.value}`);
  for (const message of own) for (const type of ['ProviderBizError', 'HeteroAgentRuntimeError', 'RateLimitExceeded']) for (const provider of [undefined, 'openai', 'lobehub']) for (const configuredProvider of [undefined, 'openai', 'lobehub'])
    await record('stored', { configuredProvider, error: { body: { provider }, message, type } }, (input: any) => formatErrorForState(input.error, { configuredProvider: input.configuredProvider }));
  // A capital with a dot becomes two characters, so none of these fits.
  for (const { match } of ERROR_PATTERNS) if (match.caseInsensitive && match.value.includes('i')) await store({ message: match.value.replace('i', 'İ'), type: 'ProviderBizError' });
  for (const { errorType, match, provider } of ERROR_PATTERNS) for (const vendor of [provider ?? []].flat()) await store({ error: { message: match.value }, errorType: errorType ?? 'ProviderBizError', provider: vendor });
  for (const type of ['ProviderBizError', 'UpstreamHttpError']) for (const message of ['boom', '429 slow down']) for (const status of STATUSES)
    for (const body of [{ status }, { statusCode: status }, { error: { status } }, { status, statusCode: 402 }, { statusCode: status, error: { status: 402 } }, { status: String(status) }]) await all({ body, message, type });
  for (const code of [...QUOTA_CODES, 'other']) for (const type of [...REFINABLE, 'RateLimitExceeded', 'QuotaLimitReached', 'ModelNotFound'])
    for (const body of [{ code }, { error: { code } }, { error: { error: { code } } }, { error: { error: { error: { code } } } }]) await all({ body, message: 'boom', type });
  for (const type of [403, '403', 401]) for (const body of [undefined, {}, { reason: 'frozen' }, { reason: 'not_onboarded' }, { reason: '' }, { reason: 1 }, { tier: 'max' }, { tier: '' }, { tier: 1 }, { reason: 'frozen', tier: 'max' }, { reason: '', tier: 'max' }, { error: { tier: 'max' } }, 'text']) for (const message of ['boom', 'Available on PAID plans only', 'x is not included in this plan', 'It needs a Plus, Pro or Max subscription', 'It requires Auto or a top-up package', 'These require a Max plan or a paid Workspace plan', undefined]) for (const key of ['type', 'errorType']) await all({ [key]: type, body, message });

  // As the model gateway passes them on.
  for (const more of [{ plan: 'free', tier: 'max' }, { reason: 'not_onboarded' }, { reason: 'abuse' }, {}]) await all({ _responseBody: more, error: { message: 'Not allowed' }, errorType: 403, provider: 'lobehub' });

  for (const type of TYPES) for (const errorRef of REFS) await store({ errorRef, message: 'boom', type });
  for (const type of REFINABLE) for (const message of ['boom', '429 slow down', 'Rate limit reached for x']) for (const errorRef of REFS) await all({ body: { status: 503 }, errorRef, message, type });
  // A failure of a CLI agent that nothing classifies.
  for (const type of ['HeteroAgentRuntimeError', 'AgentRuntimeError', 'ModelNotFound', 'Nothing', 500]) for (const agentType of [undefined, 'codex', 'hermes', 5]) for (const code of [undefined, 'other', 'ENOENT'])
    for (const more of [{}, { errorRef: 'E1', isFallback: false, numericId: 1 }]) await all({ ...more, body: { agentType, code, stderr: 'killed' }, message: 'boom', type });

  // Failures of a CLI that only its words tell.
  for (const agentType of [...LOCAL_HETEROGENEOUS_AGENT_TYPES, 'deepseek-harness', 'hermes', undefined]) for (const message of [...FAILURES, ...QUOTAS]) {
    if (!['claude-code', 'codex', 'deepseek-harness', 'hermes'].includes(agentType) && !['Not logged in', 'Error: spawn codex ENOENT'].includes(message)) continue;
    await both({ body: { agentType }, message, type: 'AgentRuntimeError' });
    await both({ body: { agentType, command: '/bin/x', message: 'mine', stderr: message }, message: 'boom', type: 'HeteroAgentRuntimeError' });
    await both({ agentType, message });
  }

  // Whose account ran out: the platform's own, or one the user connected.
  const spent = ERROR_PATTERNS.flatMap(({ code, match }: any) => (code === 'InsufficientQuota' && match.kind === 'substring' ? [match.value] : []));
  const limits = ['boom', '429 slow down', 'Rate limit reached for x', 'Token limit reached', 'Slow down.\nTPM token limit reached', 'Slow down.\nToken limit reached.\nBye', 'max output\ntoken limit reached', 'Model not found', ...spent];
  for (const type of [...REFINABLE, 500, 'RateLimitExceeded', 'QuotaLimitReached', 'InsufficientQuota', 'ModelNotFound']) for (const message of limits)
    for (const provider of [undefined, 'lobehub', 'azure']) for (const configuredProvider of [undefined, 'lobehub', 'openai']) {
      if (spent.indexOf(message) > 3 && (provider === 'lobehub' || configuredProvider === 'openai')) continue;
      const error = pick([{ body: { provider }, message, type }, { errorType: type, message, provider }]);
      await record('stored', { configuredProvider, error }, (input: any) => formatErrorForState(input.error, { configuredProvider: input.configuredProvider }));
      // Whoever stores it again does not know the provider of the run.
      await both(JSON.parse(JSON.stringify(formatErrorForState(error, { configuredProvider }))));
    }
  for (const body of [undefined, null, 'text', [1], { configuredProvider: 'lobehub' }, { configuredProvider: 5, provider: 'lobehub' }, { code: 'insufficient_quota' }]) for (const type of ['RateLimitExceeded', 'InsufficientQuota', 'ProviderBizError']) for (const configuredProvider of [undefined, 'lobehub', 'openai'])
    await record('stored', { configuredProvider, error: { body, message: 'usage limit has been reached', type } }, (input: any) => formatErrorForState(input.error, { configuredProvider: input.configuredProvider }));

  // Where the message, the budget and the provider are found.
  for (let depth = 1; depth <= 8; depth++) for (const key of ['error', 'body', '_responseBody']) {
    let error: any = { message: 'deep' };
    for (let i = 0; i < depth; i++) error = { [key]: error, message: pick(['error', ' ']) };
    for (const type of [{}, { type: 'Nothing' }, { errorType: 'Nothing' }]) await all({ ...error, ...type });
  }
  const layers = [undefined, null, '', 'text', { message: 'own' }, { a: 1 }, { error: { b: 2, message: 'nested' }, a: 1 }, { error: 'text', provider: 'inner', budget: null }];
  for (const body of layers) for (const shown of layers) for (const error of layers) {
    const fields = { body, _responseBody: shown, error };
    await all({ ...fields, errorType: 'ProviderBizError', provider: 'openai', budget: BUDGET });
    if (!error) await all({ ...fields, type: 'ProviderBizError' });
    if (!body && !error) for (const type of [{}, { errorType: 'ModelEmptyCompletion' }]) await all({ exception: { ...fields, ...type, message: 'boom', name: 'CustomError' } });
  }
  // Text is not always where it should be.
  for (const type of ['Nothing', 'ModelNotFound', 403]) for (const message of [5, 0, null, { a: 1 }, ['a']]) await all({ message, type });
  for (const type of [...REFINABLE, 500]) for (const message of [0, null, false]) await all({ message, type });
  for (const kind of [{}, { type: '' }, { type: 0 }, { errorType: '' }, { errorType: 0, type: 'x' }, { errorType: '', type: 'x' }, { errorType: null, type: 'x' }, { errorType: true, type: 'x' }, { errorType: ['a'], type: 'x' }, { errorType: 'x', type: 5 }])
    for (const rest of [{}, { message: 'error' }, { message: ' ' }, { body: { error: { message: 5 } } }, { body: { error: { message: '' }, message: 'body' } }, { body: 'text' }, { error: { error: { message: ['a'] } } }, { error: { message: 'inner' }, message: 'outer' }, { body: { a: 1 }, error: { message: 'inner' } }]) {
      await all({ ...kind, ...rest });
      if (!('body' in rest)) await all({ exception: { message: '', ...kind, ...rest } });
    }
  for (const name of [...Object.keys(NATIVE), 'AbortError', '']) for (const message of ['boom', '', 'error']) for (const type of [{}, { errorType: '' }, { errorType: 'StreamChunkError' }]) await all({ exception: { ...type, message, name } });
  for (const stack of ['', 'at x', 'a'.repeat(1000), 'a'.repeat(1001), `${'a'.repeat(999)}😀`, 'é'.repeat(1000)]) for (const type of [{}, { errorType: 'ModelEmptyCompletion' }]) await all({ exception: { message: 'boom', stack, ...type } });

  for (const cause of CAUSES) for (const type of [{}, { errorType: 'ModelEmptyCompletion' }, { _responseBody: { cause: 'shown', traceId: 'x' } }]) await all({ exception: { cause, message: 'Failed query', name: 'Error', ...type } });

  await real(new ModelEmptyError(undefined, { contentLength: 0, finishReason: 'stop', provider: 'openai' }));
  await real(new ModelRefusalError('declined'));
  for (const data of ['text', { message: 'boom' }, { body: { context: 'x', message: 'blocked', provider: 'openai' }, type: 'ProviderContentPolicyViolation' }, { error: { message: 'missing' }, errorType: 'OllamaBizError', provider: 'ollama' }, { message: 'boom', type: 'api_error' }, { body: { errorType: 'x' }, message: 'no key', type: 'InvalidProviderAPIKey' }]) await real(createStreamExecutionError(data, { messagePrefix: 'LLM stream error: ' }));

  for (const agentType of LOCAL_HETEROGENEOUS_AGENT_TYPES) for (const detail of ["You've hit your weekly limit · resets Jul 3 at 1pm", '401 Unauthorized: invalid api key. Please run /login', 'Not logged in']) await all(classifyCliMessageError({ agentType, detail }) ?? { agentType, message: detail });
  for (const kind of [...Object.keys(HETERO_ERROR_SPECS), 'overloaded', 'rate_limit', 'toString']) for (const body of [{ code: kind }, { details: { kind } }, { code: 'other', details: { kind, more: 1 }, message: 'own' }, { code: kind, message: 'limit reached' }]) await all({ agentType: 'codex', message: 'x', ...body });
  await all({ agentType: 'codex', code: 'usage_limit', details: { kind: 'other' }, message: 'x' });
  await all({ body: { agentType: 'codex', message: 'weekly limit' }, message: "You've reached your", type: 'AgentRuntimeError' });
  for (const text of QUOTAS) for (const body of [{ message: text }, { error: text }, { stderr: text }, { stderr: text, code: 'overloaded' }, { message: text, rateLimitInfo: { status: 'x' } }]) await all({ body: { agentType: 'claude-code', ...body }, message: 'CLI failed', type: 'AgentRuntimeError' });

  for (let i = 0; i < rounds * 40; i++) {
    const error = pick([shell, shell, shell, agent, exception, exception])();
    await (i % 10 === 0 ? all(error) : both(error));
    await store(storedForm(error));
  }
  process.exit(0);
})();
