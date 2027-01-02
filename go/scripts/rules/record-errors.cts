/** How failed model calls and failed tools are read, retried and stored. */
const {
  chance,
  int,
  load,
  loadInternals,
  maybe,
  pick,
  record,
  rounds,
  some,
} = require('./kit.cts');

const { CODE_ALIASES, ERROR_CODE_SPECS } = loadInternals(
  'packages/model-runtime/src/errors/specs.ts',
  ['CODE_ALIASES', 'ERROR_CODE_SPECS'],
);
const { ServerLLMTransport } = load(
  'apps/server/src/modules/AgentRuntime/adapters/ServerLLMTransport.ts',
);
const { ModelEmptyError } = load('packages/model-runtime/src/errors/modelEmptyCompletion.ts');
const { executeToolWithRetry, getLLMRetryDelayMs, shouldRetryLLM } = load(
  'packages/agent-runtime/src/utils/runtimeRetry.ts',
);
const { ToolExecutionService, normalizeExecutionError } = loadInternals(
  'apps/server/src/services/toolExecution/index.ts',
  ['ToolExecutionService', 'normalizeExecutionError'],
);
const { truncateToolResult } = load('packages/prompts/src/toolResult/index.ts');
const policy = new ServerLLMTransport({ operationId: 'op', stepIndex: 0 }).retryPolicy;

const TYPES = [
  ...Object.keys(ERROR_CODE_SPECS),
  ...Object.keys(CODE_ALIASES),
  'Unauthorized',
  'AgentRuntimeError',
  'ProviderBizError',
  'StreamChunkError',
  'Other',
  ' ProviderBizError ',
  '',
];
const MESSAGES = [
  'Too many requests: 429',
  'HTTP 503',
  'got 4290',
  'error 401 and 500',
  'x401',
  'connection reset',
  'ECONNRESET',
  'network down',
  'rate limit',
  'timeout',
  'timed out',
  'temporarily unavailable',
  '403',
  'Context Window exceeded',
  'bad API key',
  'billing',
  'Forbidden',
  'insufficient quota',
  'Invalid Request',
  'maximum context length',
  'model not found',
  'permission denied',
  'payload too big',
  'too many tokens',
  'unauthorized',
  'invalid_request_error',
  'input_schema: x',
  'field required',
  'missing required',
  'something else',
  'İSTANBUL ΟΔΟΣ',
  '',
  'service unavailable',
  'too many requests',
  'socket hang up',
  'econnrefused',
  'enotfound',
  'invalid value',
  'malformed',
  'schema mismatch',
  'cannot parse',
  'not found',
  'not implemented',
  'quota used up',
  'not configured',
  ' 403: forbidden ',
  'forbidden',
  '403forbidden',
  'was forbidden',
];
const CODES = [
  'rate limit',
  'RATE_LIMITED',
  'timeout-now',
  'unauthorized',
  ' model not-found ',
  'FORBIDDEN',
  'BAD_REQUEST',
  '-not-found',
  'bad--request',
  '- x -',
  'service  unavailable',
  'MCP_SSRF_BLOCKED',
  'MCP_EXECUTION_ERROR',
  'CLOUD_MCP_EXECUTION_ERROR',
  'LOBEHUB_SKILL_ERROR',
  'NOT_IMPLEMENTED',
  'INVALID_ARGUMENT',
  'INSUFFICIENT_PERMISSIONS',
  'PERMISSION_DENIED',
  'CONTENT_POLICY_VIOLATION',
  'TOO_MANY_REQUESTS',
  'MANIFEST_NOT_FOUND',
  'MCP_CONFIG_NOT_FOUND',
  'other',
  '',
  429,
  401,
  403,
  500,
  0,
  null,
];
const STATUSES = [0, 200, 400, 401, 403, 404, 408, 409, 418, 422, 425, 429, 499, 500, 529];
const fields = (p: number, message = () => pick(MESSAGES) as unknown) =>
  maybe(
    {
      message,
      code: () => pick(CODES),
      type: () => pick(TYPES),
      errorType: () => pick(TYPES),
      status: () => pick([...STATUSES, '500']),
      statusCode: () => pick(STATUSES),
    },
    p,
  );
const plain = () => ({
  ...fields(0.25),
  ...maybe({ message: () => pick([5, { a: 1 }]) }, 0.03),
  ...maybe({
    error: () =>
      pick([
        () => ({ ...fields(0.35), ...maybe({ error: () => fields(0.35) }) }),
        () => ({ ...fields(0.35), ...maybe({ reason: () => 'idle', stage: () => 'first_chunk' }) }),
        () => 'text',
        () => null,
      ])(),
  }),
});
const exception = () => ({
  exception: { ...fields(0.3), ...maybe({ name: () => pick(['TypeError', 'AbortError']) }, 0.3) },
});
const DIAGNOSTICS: Record<string, unknown> = {
  finishReason: 'network_error',
  contentLength: 0,
  reasoningLength: 0,
  imageCount: 0,
  toolCallCount: 0,
};
const blank = () => ({
  exception: {
    name: 'ModelEmptyError',
    errorType: 'ModelEmptyCompletion',
    message: 'The model provider returned an empty completion.',
    diagnostics: {
      ...DIAGNOSTICS,
      ...maybe({ [pick(Object.keys(DIAGNOSTICS))]: () => pick([1, 'stop', null]) }, 0.4),
      ...maybe({ cost: () => 0, outputTokens: () => 0 }, 0.1),
    },
  },
});
const failure = () =>
  pick([
    plain,
    plain,
    exception,
    blank,
    () => pick(MESSAGES),
    () => ({
      errorType: pick([
        'ClientLlmExecutorLost',
        'ClientLlmTimeout',
        'ClientLlmExecutorUnavailable',
      ]),
      error: maybe({ stage: () => pick(['first_chunk', 'total']) }),
    }),
    () => pick([null, 5, []]),
  ])();

const revive = (error: any) => {
  if (!error?.exception) return error;
  const { message, ...rest } = error.exception;
  if (rest.name === 'ModelEmptyError') return new ModelEmptyError(message, rest.diagnostics);
  return Object.assign(new Error(message ?? ''), rest);
};
const model = ({ error: given, provider }: any) => {
  const error = revive(given);
  const { code, kind, message } = policy.classifyError(error);
  const maxAttempts = policy.maxAttempts(provider);
  const budget = policy.resolveRetryBudget(provider, error);
  const delays = Array.from({ length: 7 }, (_, i) => i + 1).map((attempt) =>
    attempt <= maxAttempts && shouldRetryLLM(kind, attempt, budget)
      ? getLLMRetryDelayMs(attempt)
      : null,
  );
  return { code: code ?? '', delays, kind, maxAttempts, message };
};
const toolFailure = () =>
  pick([
    () => ({
      ...fields(0.25),
      ...maybe(
        {
          kind: () => pick(['stop', 'retry', 'replan']),
          detail: () => 1,
          doc_url: () => 'https://x',
          hint: () => 'do this',
        },
        0.2,
      ),
      ...maybe(
        {
          error: () => ({
            ...fields(0.35),
            ...maybe({ doc_url: () => 'https://y', hint: () => '' }, 0.2),
          }),
          errorBody: () =>
            maybe(
              { error: () => ({ ...fields(0.4), ...maybe({ hint: () => 'inner' }, 0.3) }) },
              0.8,
            ),
          body: () => maybe({ code: () => pick(CODES) }),
        },
        0.3,
      ),
    }),
    exception,
    () => pick(MESSAGES),
    () => pick([null, undefined, '']),
  ])();
// The raw error stays in the result as it was.
const settle = async (result: any) => {
  const service = new ToolExecutionService({
    builtinToolsExecutor: { execute: async () => ({ ...result, success: false }) },
  });
  const { executionTime, success, ...settled } = await service.executeTool(
    { apiName: 'run', identifier: 'x', type: 'builtin' },
    { skipResultTruncation: true },
  );
  return { ...settled, ...('errorData' in result && { errorData: undefined }) };
};
const LONG = [
  'x'.repeat(4005),
  `${'line\n'.repeat(900)}end`,
  `${'é'.repeat(3999)}😀tail\nmore`,
  `a\n${'b'.repeat(5000)}\nc`,
  'y'.repeat(4000),
  'y'.repeat(4001),
  `${'z'.repeat(3999)}\n${'w'.repeat(4001)}`,
];

(async () => {
  for (const errorType of TYPES)
    await record('model', { provider: 'p', error: { errorType, message: 'x' } }, model);
  for (const message of MESSAGES) {
    await record('model', { provider: 'p', error: message }, model);
    await record(
      'model',
      { provider: 'p', error: { errorType: 'ProviderBizError', message } },
      model,
    );
    await record('tool', { error: message, fallback: 'failed' }, (input: any) =>
      normalizeExecutionError(input.error, input.fallback),
    );
    await record('settle', { content: message }, settle);
  }
  // A word or a code decides differently next to another sign.
  for (const word of [
    'unauthorized',
    'forbidden',
    'permission denied',
    'api key',
    'quota',
    'billing',
    'not configured',
    'invalid',
    'malformed',
    'schema',
    'parse',
    'not found',
    'missing required',
    'not implemented',
    'timeout',
    'timed out',
    'too many requests',
    'temporarily unavailable',
    'service unavailable',
    'network',
    'socket hang up',
    'econnreset',
    'econnrefused',
    'enotfound',
  ])
    for (const rest of ['', ' invalid', ' network'])
      await record('tool', { error: word + rest, fallback: '' }, (input: any) =>
        normalizeExecutionError(input.error, input.fallback),
      );
  for (const code of CODES)
    for (const status of [400, 403, 429]) {
      await record('tool', { error: { code, status }, fallback: 'x' }, (input: any) =>
        normalizeExecutionError(input.error, input.fallback),
      );
      await record('settle', { content: 'x', error: { code, status } }, settle);
      await record('model', { provider: 'p', error: { code, status } }, model);
    }
  for (const status of [...STATUSES, 501])
    for (const message of ['x', 'billing', 'timeout', 'invalid']) {
      for (const error of [
        { status, message, errorType: 'ProviderBizError' },
        { status, message },
        { exception: { status, message } },
        { exception: { statusCode: status, message } },
      ])
        await record('model', { provider: 'p', error }, model);
      for (const error of [{ status, message }, { exception: { status, message } }])
        await record('tool', { error, fallback: '' }, (input: any) =>
          normalizeExecutionError(revive(input.error), input.fallback),
        );
    }
  for (const message of ['4030 items', '4041 items'])
    await record('model', { provider: 'p', error: message }, model);
  for (const content of ['a\nbbbb\nc', 'a\nbbbbb\nc', 'bbbb\nc', 'abc\nbbbbb'])
    await record('truncate', { content, limit: 4 }, (input: any) =>
      truncateToolResult(input.content, input.limit),
    );
  for (const field of ['status', 'statusCode'])
    for (const error of [
      { [field]: 403 },
      { error: { [field]: 403 } },
      { errorBody: { error: { [field]: 403 } } },
    ])
      await record('settle', { content: 'x', error }, settle);
  for (const error of [
    { message: 5 },
    { error: { message: 5 } },
    { message: 5, error: { message: 'inner' } },
    {},
  ])
    await record('model', { provider: 'p', error }, model);
  for (const code of CODES) {
    await record('model', { provider: 'p', error: { code } }, model);
    await record('tool', { error: { code }, fallback: '' }, (input: any) =>
      normalizeExecutionError(input.error, input.fallback),
    );
    await record('settle', { content: 'failed', error: { code } }, settle);
  }
  for (const diagnostics of [DIAGNOSTICS])
    for (const name of ['ModelEmptyError', 'Error'])
      await record(
        'model',
        {
          provider: 'p',
          error: {
            exception: { name, errorType: 'ModelEmptyCompletion', message: 'x', diagnostics },
          },
        },
        model,
      );
  for (const errorType of [
    'ClientLlmExecutorLost',
    'ClientLlmTimeout',
    'ClientLlmExecutorUnavailable',
  ])
    for (const stage of ['first_chunk', 'total', undefined])
      for (const message of ['timeout', 'x'])
        await record(
          'model',
          { provider: 'p', error: { errorType, message, error: { stage } } },
          model,
        );
  for (const provider of ['p', 'lobehub']) {
    for (const error of [
      { errorType: 'ProviderStreamInterrupted', message: 'terminated' },
      { type: 'ProviderStreamInterrupted', message: 'Stream ended unexpectedly' },
      { errorType: 'InvalidProviderAPIKey', type: 'ProviderStreamInterrupted', message: 'x' },
      {
        exception: {
          errorType: 'ProviderStreamInterrupted',
          message: 'LLM stream error: terminated',
          name: 'Error',
        },
      },
      {
        exception: {
          type: 'ProviderStreamInterrupted',
          message: 'Stream ended unexpectedly',
          name: 'Stream parsing error',
        },
      },
    ])
      await record('model', { provider, error }, model);
  }
  for (const error of [{ errorBody: { error: {} } }, { status: 403 }, { message: '' }])
    await record('settle', { content: '', error }, settle);
  for (const code of [403, 429])
    for (const error of [{ code }, { error: { code } }, { error: { error: { code } } }])
      await record('model', { provider: 'p', error }, model);
  for (const error of [null, 5, true])
    for (const fallback of ['', 'x', 'forbidden'])
      await record('tool', { error, fallback }, (input: any) =>
        normalizeExecutionError(input.error, input.fallback),
      );
  for (const field of ['message', 'code', 'type', 'errorType', 'status', 'statusCode']) {
    const signs = {
      message: 'forbidden',
      code: 'FORBIDDEN',
      type: 'InvalidProviderAPIKey',
      errorType: 'InvalidProviderAPIKey',
      status: 403,
      statusCode: 403,
    } as Record<string, unknown>;
    const sign = { [field]: signs[field] };
    for (const error of [sign, { error: sign }, { error: { error: sign } }])
      await record('model', { provider: 'p', error }, model);
  }
  for (const status of STATUSES) {
    await record('model', { provider: 'p', error: { status, message: 'x 429' } }, model);
    await record('tool', { error: { status }, fallback: 'x' }, (input: any) =>
      normalizeExecutionError(input.error, input.fallback),
    );
    await record('settle', { content: 'failed', errorData: { statusCode: status } }, settle);
  }
  for (const content of LONG)
    for (const limit of [4000])
      await record('truncate', { content, limit }, (input: any) =>
        truncateToolResult(input.content, input.limit),
      );
  for (const size of [4000, 4001])
    await record('tool', { error: 'e'.repeat(size), fallback: '' }, (input: any) =>
      normalizeExecutionError(input.error, input.fallback),
    );
  await record('tool', { error: { message: LONG[1] }, fallback: LONG[0] }, (input: any) =>
    normalizeExecutionError(input.error, input.fallback),
  );
  for (const kind of ['retry', 'replan', 'stop', undefined])
    for (const success of [true, false])
      for (const shape of [{ kind }, 'text', undefined])
        await record(
          'toolRetry',
          { success, error: shape },
          async (input: any) =>
            (await executeToolWithRetry(async () => input, { maxRetries: 2 })).attempts,
        );
  for (let i = 0; i < rounds * 12; i++) {
    await record('model', { provider: pick(['p', 'p', 'lobehub']), error: failure() }, model);
    await record(
      'tool',
      { error: toolFailure(), fallback: pick(['', 'failed', ...MESSAGES]) },
      (input: any) => normalizeExecutionError(revive(input.error), input.fallback),
    );
    await record(
      'settle',
      {
        content: pick(['failed', ...MESSAGES]),
        ...maybe({ error: toolFailure, errorData: toolFailure }, 0.6),
        extra: 1,
      },
      (input: any) =>
        settle({
          ...input,
          ...('error' in input && { error: revive(input.error) }),
          ...('errorData' in input && { errorData: revive(input.errorData) }),
        }),
    );
    if (i % 4 === 0)
      await record(
        'truncate',
        {
          content: some(6, () => pick(['ab', 'é', '😀', '\n', 'long line ', '\uD83D'])).join(''),
          limit: 1 + int(9),
        },
        (input: any) => truncateToolResult(input.content, input.limit),
      );
  }
  process.exit(0);
})();
