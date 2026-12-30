/** Limits, usage and the stored form of a finished or broken model reply. */
const { FALSY, chance, int, load, maybe, pick, record, rounds, some } = require('./kit.cts');

const { finalizeCallLlmTurn, persistInterruptedCallLlmResult } = load(
  'packages/agent-runtime/src/executors/callLlmFinalizer.ts',
);
const { UsageCounter } = load('packages/agent-runtime/src/core/UsageCounter.ts');
const { isBlockedBeforeExecution, toolResultMetadata } = load(
  'packages/agent-runtime/src/executors/toolPersistence.ts',
);
const { buildRepeatGuardReminder, resetToolCallRepeatGuardOnSteer, updateToolCallRepeatGuard } =
  load('packages/agent-runtime/src/utils/toolCallRepeatGuard.ts');
const { updateToolErrorStreaks, withRepeatedToolErrorNote } = load(
  'packages/agent-runtime/src/utils/toolErrorStreak.ts',
);
console.error = () => {};

const NUMBERS = [0, 1, 7, 120, 0.1, 0.2, 3.3e-7, 1e9];
const FIELDS = [
  'inputCachedTokens',
  'inputCacheMissTokens',
  'inputWriteCacheTokens',
  'inputWriteCacheTokens1h',
  'inputTextTokens',
  'inputImageTokens',
  'inputAudioTokens',
  'inputVideoTokens',
  'inputCitationTokens',
  'inputToolTokens',
  'outputTextTokens',
  'outputImageTokens',
  'outputAudioTokens',
  'outputReasoningTokens',
  'acceptedPredictionTokens',
  'rejectedPredictionTokens',
  'totalInputTokens',
  'totalOutputTokens',
  'totalTokens',
  'cost',
];
const modelUsage = () => ({
  ...Object.fromEntries(some(20, () => [pick(FIELDS), pick(NUMBERS)])),
  ...maybe(
    {
      totalInputTokens: () => int(999),
      totalTokens: () => int(999),
      cost: () => pick(NUMBERS),
      extra: () => 1,
    },
    0.6,
  ),
});
const IDS = ['c0', 'c1', 'c2', 'c3', 'c4'];
const TOOLS = [
  ['web', 'search'],
  ['web', 'open'],
  ['files', 'read'],
  ['none', 'x'],
  ['web', 'once'],
];
const ARGS = [
  '{"b":1,"a":2}',
  '{"a":2,"b":1}',
  '{"q":"x"}',
  '{}',
  ' oops ',
  'oops',
  '',
  '{"é":1,"e":2,"E":3,"_":4,"-":5,"10":6,"9":7,"f":[{"b":1,"a":2}]}',
];
const call = (id: string) => {
  const [identifier, apiName] = pick(TOOLS);
  return { id, identifier, apiName, arguments: pick(ARGS), type: 'builtin' };
};
const calls = (max: number) => some(max, () => 0).map((_, i) => call(IDS[i % 5]));
const sent = (list: any[]) =>
  list.map((c) => ({
    id: c.id,
    type: 'function',
    function: {
      name: chance(0.95) ? `${c.identifier}____${c.apiName}` : '',
      arguments: c.arguments,
    },
    ...maybe({ thoughtSignature: () => 's' }, 0.1),
  }));
const text = () => pick(['', 'answer', 'é\n"q"']);
const parts = () =>
  some(2, () =>
    pick([
      { type: 'text', text: 'a' },
      { type: 'image', image: 'u' },
    ]),
  );
const output = (toolsCalling: any[]) => ({
  answerSalvagedFromReasoning: chance(0.1),
  content: text(),
  contentParts: parts(),
  hasContentImages: chance(0.15),
  hasReasoningImages: chance(0.1),
  reasoningParts: parts(),
  thinkingContent: text(),
  grounding: pick([null, { citations: [] }]),
  imageList: chance(0.2) ? [{ id: 'i', url: 'u' }] : [],
  toolsCalling,
  toolCalls: sent(toolsCalling),
  ...maybe({ finishReason: () => pick(['stop', 'tool_calls', 'abort', '']) }, 0.8),
  ...maybe(
    { reasoning: () => maybe({ content: text, signature: () => 'sig' }, 0.7), usage: modelUsage },
    0.6,
  ),
  ...maybe(
    {
      executionSite: () => 'client',
      observationId: () => 'o',
      traceId: () => 't',
      speed: () => ({ tps: 12.5, ttft: 3 }),
      promptCache: () => ({ ttl: '5m' }),
      usageEstimated: () => true,
    },
    0.3,
  ),
});

const MANIFESTS = {
  web: {
    api: [
      { name: 'search', maxCallsPerOperation: 3 },
      { name: 'open', maxCallsPerOperation: 0 },
      { name: 'once', maxCallsPerOperation: 1 },
    ],
  },
  files: { api: [{ name: 'read' }, { name: 'write', maxCallsPerOperation: 2.5 }] },
};
const host = (messages: Record<string, unknown>) => ({
  operation: { operationId: 'op', stepIndex: 1, agentId: 'agent' },
  transports: { messages, stream: { publishChunk: async () => {}, publishEvent: async () => {} } },
});
const finalize = async (input: any) => {
  let update: any;
  const { state, output, attempts, contextAccounting } = input;
  const { newState, nextContext } = await finalizeCallLlmTurn({
    assistantMessageId: 'a',
    attempts,
    contextAccounting,
    events: [],
    host: host({ update: async (_: string, value: any) => void (update = value) }),
    model: 'm',
    output,
    provider: 'p',
    state,
  });
  const { toolCallRepeatGuard: guard, usage, cost, messages } = newState;
  return {
    update,
    guard,
    message: messages.at(-1),
    usage,
    cost,
    refused: nextContext.payload.overBudgetToolCalls ?? [],
  };
};
const limits = async (input: any) => {
  const { guard, refused, message, update } = await finalize({
    ...input,
    output: {
      ...output([]),
      content: 'kept',
      finishReason: input.finishReason,
      toolsCalling: input.calls,
      toolCalls: sent(input.calls),
    },
  });
  return {
    guard,
    refused,
    stop: update.metadata.finishType === 'tool_call_repeat_limit' ? message.content : null,
  };
};
const stateOf = (guard: any, messages: any[]) => ({
  messages,
  operationToolSet: { manifestMap: MANIFESTS },
  toolCallRepeatGuard: guard,
});

/** One run whose tools answer the same or something new, flat or folded. */
const simulate = async (
  turns: number,
  settings: {
    calls: () => any[];
    news: number;
    share: number;
    steady?: boolean;
    shown?: number;
    contentOf?: () => unknown;
  },
) => {
  let guard: any;
  const messages: any[] = [{ id: 'u', role: 'user', content: 'go' }];
  for (let turn = 0; turn < turns; turn++) {
    const input = {
      state: stateOf(guard, messages.slice(-(settings.shown ?? 5))),
      calls: settings.calls(),
      finishReason: chance(0.97) ? 'tool_calls' : 'abort',
    };
    const result = await limits(JSON.parse(JSON.stringify(input)));
    if (result.stop || result.refused.length > 0 || chance(settings.share))
      await record('limits', input, limits);
    if (result.stop) return;
    guard = result.guard;
    const refused = new Set(result.refused.map((r: any) => r.id));
    const rows = input.calls.map((c, i) => {
      const id = `m${turn}-${i}`;
      if (settings.contentOf)
        return { row: id, call: c, content: settings.contentOf(), steady: true };
      if (settings.steady)
        return {
          row: id,
          call: c,
          content: 'same',
          images: { images: [{ url: 'img' }] },
          steady: true,
        };
      const images = chance(0.1)
        ? { images: [{ url: chance(settings.news) ? id : 'img' }, { url: 5 }, null] }
        : {};
      return {
        row: id,
        call: c,
        content: refused.has(c.id)
          ? 'refused'
          : chance(settings.news)
            ? id
            : pick(['same', 'same', 'same', '', { a: 1 }]),
        images,
      };
    });
    if (chance(0.5))
      messages.push(
        { id: `a${turn}`, role: 'assistant', tools: input.calls },
        ...rows.map(({ row, call: c, content, images, steady }: any) => ({
          role: 'tool',
          plugin: c,
          tool_call_id: c.id,
          content,
          pluginState: images,
          ...maybe({ id: () => row }, steady ? 1 : 0.95),
          ...maybe({ contentLength: () => 9 }, 0.1),
        })),
      );
    else
      messages.push({
        id: `a${turn}`,
        role: 'assistantGroup',
        children: [
          { id: 'x' },
          {
            id: 'y',
            tools: rows.map(({ row, call: c, content, images, steady }: any) => ({
              ...c,
              ...maybe(
                {
                  result: () => ({
                    content,
                    ...maybe({ id: () => `r${row}`, contentLength: () => 4 }, 0.2),
                    [pick(['state', 'pluginState'])]: images,
                  }),
                },
                steady ? 1 : 0.95,
              ),
              ...maybe({ result_msg_id: () => row }, steady ? 1 : 0.9),
            })),
          },
        ],
      });
  }
};

/** What the calls of one step came to: the guard after it, and what the model reads of each. */
const failures = (input: any) => ({
  guard:
    updateToolErrorStreaks(
      input.guard,
      input.results.map(({ call: tool, result }: any) => ({ outcome: result, tool })),
    ) ?? null,
  noted: input.results.map(({ call: tool, result }: any) =>
    withRepeatedToolErrorNote({ toolCallRepeatGuard: input.guard }, tool, result),
  ),
});
/** One run whose tools keep failing, step after step. */
const failing = async (
  steps: number,
  settings: { calls: () => any[]; result: (call: any) => any; share: number },
) => {
  let guard: any;
  for (let step = 0; step < steps; step++) {
    const asked = settings.calls();
    const input = { state: stateOf(guard, []), calls: asked, finishReason: 'tool_calls' };
    const result = await limits(JSON.parse(JSON.stringify(input)));
    if (result.stop || chance(settings.share)) await record('limits', input, limits);
    if (result.stop) return;
    const next = {
      guard: result.guard,
      results: asked.map((c) => ({ call: c, result: settings.result(c) })),
    };
    if (chance(settings.share)) await record('failures', next, failures);
    guard = JSON.parse(JSON.stringify(failures(next).guard));
  }
};

(async () => {
  // The same error over and over, whatever the arguments are.
  {
    let n = 0;
    const [fill, read] = [
      { id: 'f', identifier: 'web', apiName: 'open' },
      { id: 'r', identifier: 'files', apiName: 'read' },
    ];
    const asks =
      (...tools: any[]) =>
      () =>
        tools.map((tool, i) => ({ ...tool, id: `${tool.id}${n++}-${i}`, arguments: `{"n":${n}}` }));
    const no = (message: string) => ({ content: message, error: { message }, success: false });
    const stale = () => no(`changed since version ${3000 + n}`);
    const ok = { content: 'fine', success: true };
    const every = (count: number, tools: any[], result: (call: any) => any) =>
      failing(count, { calls: asks(...tools), result, share: 1 });
    await every(24, [fill], stale);
    await every(24, [fill, read], stale);
    await every(24, [fill, fill], stale);
    await every(24, [fill, read], (c) => (c.apiName === 'read' && n % 9 === 0 ? ok : stale()));
    await every(24, [fill, read], (c) => (c.apiName === 'read' ? ok : stale()));
    await every(24, [fill, fill], (c) => (c.id.endsWith('-0') ? ok : stale()));
    await every(12, [fill], () => (n % 5 === 0 ? ok : stale()));
    await every(12, [fill], () => no(n % 4 === 0 ? 'another' : 'the same'));
    // Which of the limits a run stops at.
    const stuck = {
      counts: {},
      errorStreaks: { '["web","search"]': { count: 25, error: 'x', uninterrupted: 20 } },
    };
    const search = { id: 's', identifier: 'web', apiName: 'search', arguments: '{}' };
    for (const guard of [
      stuck,
      { ...stuck, apiCalls: { '["web","search"]': 3 }, overBudgetRounds: 2 },
    ])
      for (const asked of [
        [search],
        Array.from({ length: 20 }, () => search),
        Array.from({ length: 51 }, (_, i) => ({ ...search, arguments: `${i}` })),
      ])
        for (const finishReason of ['tool_calls', 'abort'])
          await record('limits', { state: stateOf(guard, []), calls: asked, finishReason }, limits);
    // A step that also tries something else goes on.
    let step = 0;
    await failing(26, {
      calls: () => asks(...(++step === 21 ? [fill, read] : [fill]))(),
      result: stale,
      share: 1,
    });
    const texts = [
      'x',
      '',
      ' a\t b\n\n c\u00A0d\uFEFF ',
      '12 and 3.5 and ٣',
      'é'.repeat(250),
      '😀'.repeat(120),
      `a${'😀'.repeat(120)}`,
      'long '.repeat(60),
      `${'9'.repeat(300)}x`,
    ];
    for (const text of texts)
      for (const result of [
        no(text),
        { content: text, error: text, success: false },
        { content: text, success: false },
        { content: 'said', error: { message: text }, success: false },
        { content: 'said', error: { type: text }, success: false },
      ])
        await failing(4, { calls: asks(fill), result: () => result, share: 1 });
    for (const content of [null, undefined, 5, { a: [1, 22] }, ['x 7']])
      for (const error of [undefined, null, 5, '', { message: 5 }, { message: '' }, []])
        await failing(4, {
          calls: asks(fill),
          result: () => ({ content, error, success: false }),
          share: 1,
        });
    for (const guard of [
      undefined,
      { counts: {} },
      { counts: { a: 1 }, pendingCallIds: ['x'] },
      {
        counts: {},
        errorStreaks: { '["web","open"]': { count: 2, error: 'x', uninterrupted: 2 } },
        novelResults: 3,
      },
    ])
      for (const results of [[], [ok], [no('x')], [no('x'), ok]])
        await record(
          'failures',
          {
            guard,
            results: results.map((result) => ({ call: { ...fill, arguments: '{}' }, result })),
          },
          failures,
        );
    for (let i = 0; i < rounds * 4; i++) {
      const errors = [no('one 1'), no('one 2'), no('two'), { content: 'one 3', success: false }];
      await failing(12, {
        calls: () => calls(3),
        result: () => (chance(0.15) ? ok : pick(errors.slice(0, chance(0.7) ? 2 : 4))),
        share: 0.2,
      });
    }
  }
  // Limits, run after run.
  for (let i = 0; i < rounds; i++) {
    const repeated = call('c0');
    const [a, b] = [call('c0'), { ...call('c0'), arguments: '{"other":1}' }];
    let odd = false;
    await simulate(24, { calls: () => [{ ...repeated, id: pick(IDS) }], news: 0.5, share: 0.01 });
    await simulate(70, {
      calls: () => {
        odd = !odd;
        return [odd ? a : b];
      },
      news: 0,
      share: 0.01,
      steady: chance(0.8),
    });
    await simulate(12, { calls: () => calls(3), news: 0.3, share: 0.08 });
    await simulate(9, {
      calls: () => [
        { ...call('c0'), identifier: 'web', apiName: 'search', arguments: `{"q":${int(999)}}` },
        ...calls(2),
      ],
      news: 1,
      share: 0.03,
    });
  }
  // A label is not another command, a measurement that wobbles no other result, and one seen before none that is new.
  for (const values of [
    ['0.1625', '0.1712'],
    ['took 0.1625s', 'took 0.21s'],
    ['open', 'closed'],
    ['1.25.3', '1.2.3', 'v1.256', '10.50 and 3.14159.'],
    ['epoch 4/100', 'epoch 5/100'],
    [{ a: 1.234 }, { a: 1.199 }],
    ['.555', '1.', '1.5', '1.55', '0.05', '0.04'],
    [`${'9'.repeat(30)}.123`, `${'9'.repeat(400)}.123`],
    Array.from({ length: 24 }, (_, i) => `r${i}`),
  ])
    for (const [key, name] of [
      ['command', 'description'],
      ['argv', 'reasoning'],
      ['code', 'description'],
      ['path', 'description'],
    ]) {
      let n = 0;
      let at = 0;
      await simulate(values.length > 6 ? 60 : 34, {
        calls: () => [
          {
            id: `l${n}`,
            identifier: 'files',
            apiName: 'read',
            arguments: JSON.stringify(
              n++ % 2 ? { [key]: 'x', [name]: `step ${n}` } : { [name]: `step ${n}`, [key]: 'x' },
            ),
          },
        ],
        contentOf: () => values[at++ % values.length],
        news: 0,
        share: 0.15,
        shown: 9,
      });
    }
  for (const args of [
    '[{"command":1,"description":2}]',
    '{"command":',
    '"command"',
    'null',
    '{"command":null,"description":"a","2":1,"1":2}',
    '{"argv":["x"],"reasoning":"b","description":"c","nested":{"description":"kept"}}',
  ])
    await simulate(3, {
      calls: () => [{ id: 'z', identifier: 'files', apiName: 'read', arguments: args }],
      contentOf: () => 'x',
      news: 0,
      share: 1,
    });
  for (const size of [50, 51])
    await record(
      'limits',
      {
        state: stateOf(undefined, []),
        calls: Array.from({ length: size }, (_, i) => ({
          id: `n${i}`,
          identifier: 'f',
          apiName: 'r',
          arguments: `${i}`,
        })),
        finishReason: 'tool_calls',
      },
      limits,
    );
  for (const size of [19, 20])
    for (const finishReason of ['stop', 'abort'])
      await record(
        'limits',
        {
          state: stateOf(undefined, []),
          calls: Array.from({ length: size }, () => ({
            id: 'n',
            identifier: 'f',
            apiName: 'r',
            arguments: '{}',
          })),
          finishReason,
        },
        limits,
      );
  // A call over its budget next to one that keeps returning the same.
  const [spent, dull] = [
    { id: 's', identifier: 'web', apiName: 'open', arguments: '{}' },
    { id: 'd', identifier: 'files', apiName: 'read', arguments: '{}' },
  ];
  for (const order of [
    [spent, dull],
    [dull, spent],
    [dull, { ...dull, id: 'e' }],
  ])
    await simulate(16, { calls: () => order, news: 0, share: 0.2, steady: true });
  // The same result counts while it is visible and nothing new came in.
  {
    const messages: any[] = [];
    let guard: any;
    for (let turn = 0; turn < 60; turn++) {
      const next = turn % 2 ? { ...dull, arguments: '{"n":1}' } : dull;
      const input = {
        state: stateOf(guard, messages),
        calls: [{ ...next, id: `d${turn}` }],
        finishReason: 'tool_calls',
      };
      const result = await limits(JSON.parse(JSON.stringify(input)));
      if (result.refused.length > 0) {
        for (const novelResults of [guard.novelResults, guard.novelResults + 1])
          for (const shown of [messages, messages.slice(0, -1), []])
            await record(
              'limits',
              { ...input, state: stateOf({ ...guard, novelResults }, shown) },
              limits,
            );
        await record(
          'limits',
          {
            ...input,
            calls: [
              { id: 's', identifier: 'web', apiName: 'search', arguments: '{}' },
              ...input.calls,
            ],
            state: stateOf({ ...guard, apiCalls: { '["web","search"]': 3 } }, messages),
          },
          limits,
        );
        for (const shown of [messages, []])
          await record(
            'limits',
            { ...input, state: stateOf({ ...result.guard, pendingCallIds: [] }, shown) },
            limits,
          );
        break;
      }
      guard = result.guard;
      messages.push({
        id: `m${turn}`,
        role: 'tool',
        tool_call_id: `d${turn}`,
        plugin: next,
        content: 'same',
      });
    }
  }
  // What the history no longer shows does not count as seen.
  for (const shown of [1, 2, 3])
    await simulate(30, {
      calls: () => [pick([dull, { ...dull, id: 'e', arguments: '{"n":1}' }])],
      news: 0,
      share: 0.1,
      steady: true,
      shown,
    });
  for (const row of [
    { role: 'tool' },
    { role: 'assistant', tools: [{}] },
    { role: 'assistant', tool_calls: [{}] },
    { role: 'assistantGroup', children: [{ tools: [{}] }] },
    { role: 'assistant' },
  ])
    await record(
      'final',
      {
        state: {
          ...stateOf(undefined, [{ id: 'u', role: 'user' }, row]),
          origin: { sourceMessageId: 'u' },
        },
        output: output([]),
      },
      async (input: any) => ({ ...(await finalize(input)), message: undefined }),
    );
  for (const stoppedByRepeatLimit of [true, false])
    await record(
      'limits',
      {
        state: stateOf({ counts: {}, stoppedByRepeatLimit }, []),
        calls: [dull],
        finishReason: 'tool_calls',
      },
      limits,
    );
  // Only a complete row of a call of the previous reply is a result.
  for (const row of [
    {},
    { tool_call_id: 'd' },
    { plugin: dull },
    { tool_call_id: 'd', plugin: dull },
  ])
    await record(
      'limits',
      {
        state: stateOf({ counts: {}, pendingCallIds: ['d'] }, [
          { id: 'm', role: 'tool', content: 'x', ...row },
        ]),
        calls: [dull],
        finishReason: 'tool_calls',
      },
      limits,
    );
  for (const role of ['assistantGroup', 'supervisor', 'assistant'])
    for (const tool of [
      { id: 'd' },
      { result: { content: 'x' } },
      { ...dull, result: { content: 'x' } },
    ])
      await record(
        'limits',
        {
          state: stateOf({ counts: {}, pendingCallIds: ['d'] }, [
            { role, children: [{ tools: [tool] }] },
          ]),
          calls: [dull],
          finishReason: 'tool_calls',
        },
        limits,
      );
  for (const [toolsCalling, toolCalls] of [
    [[], []],
    [[], sent([dull])],
    [[dull], sent([dull])],
    [[dull], []],
    [[dull, dull], []],
  ])
    await record(
      'final',
      {
        state: {
          ...stateOf(undefined, [{ id: 'u', role: 'user' }, { role: 'tool' }]),
          origin: { sourceMessageId: 'u' },
        },
        output: { ...output([]), toolsCalling, toolCalls },
      },
      async (input: any) => ({ ...(await finalize(input)), message: undefined }),
    );
  // Values that are there but count as missing.
  for (const empty of FALSY) {
    const pendingCallIds = ['d', empty];
    for (const row of [
      { tool_call_id: empty, plugin: dull },
      { tool_call_id: 'd', plugin: empty },
      { id: empty, tool_call_id: 'd', plugin: dull },
    ])
      await record(
        'limits',
        {
          state: stateOf({ counts: {}, pendingCallIds }, [
            { id: 'm', role: 'tool', content: 'x', ...row },
          ]),
          calls: [dull],
          finishReason: 'tool_calls',
        },
        limits,
      );
    for (const tool of [
      { ...dull, id: empty, result: { content: 'x' } },
      { ...dull, result: empty },
      { ...dull, result: { id: empty, content: 'x' }, result_msg_id: empty },
    ])
      await record(
        'limits',
        {
          state: stateOf({ counts: {}, pendingCallIds }, [
            { role: 'assistantGroup', children: [{ tools: [tool] }] },
          ]),
          calls: [dull],
          finishReason: 'tool_calls',
        },
        limits,
      );
    const kept: any = await limits({
      state: stateOf({ counts: {}, pendingCallIds: ['d'] }, [
        { id: 'm', role: 'tool', content: 'x', tool_call_id: 'd', plugin: dull },
      ]),
      calls: [dull],
      finishReason: 'tool_calls',
    });
    const staleResults = Object.fromEntries(
      Object.entries(kept.guard.staleResults).map(([key, entry]: any) => [
        key,
        { ...entry, resultKey: empty, stale: 30 },
      ]),
    );
    await record(
      'limits',
      {
        state: stateOf({ ...kept.guard, pendingCallIds: [], staleResults }, [
          { id: empty, role: 'tool', content: 'x', tool_call_id: 'z', plugin: dull },
        ]),
        calls: [dull],
        finishReason: 'tool_calls',
      },
      limits,
    );
  }
  const guard = { counts: {}, apiCalls: { '["web","search"]': 3 }, overBudgetRounds: 2 };
  for (const finishReason of ['tool_calls', 'abort'])
    for (const rounds of [1, 2])
      await record(
        'limits',
        {
          state: stateOf({ ...guard, overBudgetRounds: rounds }, []),
          calls: [{ id: 'c', identifier: 'web', apiName: 'search', arguments: '{}' }],
          finishReason,
        },
        limits,
      );
  // The order localeCompare gives the keys of the arguments.
  const letters = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
  const keys = () => Array.from({ length: 14 }, () => some(3, () => pick(letters)).join(''));
  const keysOf = (names: string[]) =>
    record(
      'signature',
      {
        id: 'c',
        identifier: 'web',
        apiName: 'x',
        arguments: JSON.stringify(Object.fromEntries(names.map((k, n) => [k, n]))),
      },
      (input: any) => Object.keys(updateToolCallRepeatGuard(undefined, [input]).counts)[0],
    );
  for (const names of [
    ['é', 'e', 'f', 'É', 'E'],
    ['ä', 'z', 'a', 'ö', 'o'],
    ['ß', 'ss', 's', 'st'],
    ['中', '文', 'a', '件'],
    ['я', 'а', 'Я', 'б', 'z'],
    ['ñ', 'n', 'o', 'Ñ'],
    ['😀', 'a', '1', '_'],
    ['か', 'カ', 'が', 'ア'],
    ['한', '가', 'a'],
  ])
    await keysOf(names);
  for (let i = 0; i < rounds * 4; i++)
    await record(
      'signature',
      {
        id: 'c',
        identifier: 'web',
        apiName: 'x',
        arguments: JSON.stringify(
          Object.fromEntries((i === 0 ? letters : keys()).map((k: string, n: number) => [k, n])),
        ),
      },
      (input: any) => Object.keys(updateToolCallRepeatGuard(undefined, [input]).counts)[0],
    );
  for (const guard of [
    undefined,
    { counts: { a: 1 } },
    { counts: { a: 1 }, stoppedByRepeatLimit: true },
    { counts: {}, stoppedByRepeatLimit: false },
  ])
    await record('resetLimits', { guard }, (input: any) =>
      resetToolCallRepeatGuardOnSteer(input.guard),
    );

  // Repeat signals: no-op streaks, varying errors, actionKey/resultKey/polling, cross-compression & virtual_tail reminders.
  {
    const reminder = (input: any) => buildRepeatGuardReminder(input.guard, input.messages);
    const noopCall = (n: number) => ({
      id: `np${n}`,
      identifier: 'board',
      apiName: 'patch',
      arguments: `{"n":${n}}`,
    });
    const noopResult = (hint?: string) => ({
      content: 'no change',
      state: { _repeatSignal: { effect: 'noop', ...(hint && { hint }) } },
      success: true,
    });
    const progressResult = (content: string) => ({ content, state: {}, success: true });
    let guard: any;
    for (let step = 0; step < 7; step++) {
      const asked = [noopCall(step)];
      const lim = await limits({
        state: stateOf(guard, []),
        calls: asked,
        finishReason: 'tool_calls',
      });
      await record(
        'limits',
        { state: stateOf(guard, []), calls: asked, finishReason: 'tool_calls' },
        limits,
      );
      if (lim.stop) break;
      const failIn = {
        guard: lim.guard,
        results: [{ call: asked[0], result: noopResult('Board already matches.') }],
      };
      await record('failures', failIn, failures);
      guard = JSON.parse(JSON.stringify(failures(failIn).guard));
    }

    // Varying errors: soft note at 5, hard stop at 20, stale read does not reset uninterrupted.
    let vGuard: any;
    const vCall = (n: number) => ({
      id: `vf${n}`,
      identifier: 'web',
      apiName: 'open',
      arguments: `{"n":${n}}`,
    });
    for (let step = 0; step < 22; step++) {
      const asked = [vCall(step)];
      const lim = await limits({
        state: stateOf(vGuard, []),
        calls: asked,
        finishReason: 'tool_calls',
      });
      if (step === 0 || step === 4 || step >= 19 || lim.stop) {
        await record(
          'limits',
          { state: stateOf(vGuard, []), calls: asked, finishReason: 'tool_calls' },
          limits,
        );
      }
      if (lim.stop) break;
      const failIn = {
        guard: lim.guard,
        results: [
          {
            call: asked[0],
            result: {
              content: `err kind ${String.fromCharCode(65 + (step % 5))}`,
              error: { message: `err kind ${String.fromCharCode(65 + (step % 5))}` },
              success: false,
            },
          },
        ],
      };
      if (step < 6 || step >= 19) await record('failures', failIn, failures);
      vGuard = JSON.parse(JSON.stringify(failures(failIn).guard));
    }

    // Cross-compression re-reads: soft reminder at 3 and 4, hard stop at 5.
    const rereadCall = {
      id: 'rr0',
      identifier: 'files',
      apiName: 'read',
      arguments: '{"path":"spec.md"}',
    };
    let ccGuard: any;
    let ccMessages: any[] = [{ id: 'u', role: 'user', content: 'go' }];
    for (let round = 0; round < 6; round++) {
      if (round > 0) {
        ccMessages = [{ id: `cg${round}`, role: 'compressedGroup', content: 'summary' }];
      }
      const nextCall = { ...rereadCall, id: `rr${round}` };
      const lim = await limits({
        state: stateOf(ccGuard, ccMessages),
        calls: [nextCall],
        finishReason: 'tool_calls',
      });
      await record(
        'limits',
        { state: stateOf(ccGuard, ccMessages), calls: [nextCall], finishReason: 'tool_calls' },
        limits,
      );
      if (lim.stop) break;
      ccGuard = lim.guard;
      ccMessages.push({
        id: `mrr${round}`,
        role: 'tool',
        tool_call_id: nextCall.id,
        plugin: nextCall,
        content: 'static spec',
      });
      await record('reminder', { guard: ccGuard, messages: ccMessages }, reminder);
    }

    // actionKey + resultKey + imageEpoch reset + polling suppression.
    let akGuard: any;
    const akMessages: any[] = [{ id: 'u', role: 'user', content: 'go' }];
    for (let step = 0; step < 8; step++) {
      const nextCall = {
        id: `ak${step}`,
        identifier: 'ui',
        apiName: 'act',
        arguments: `{"x":${100 + step},"y":200}`,
      };
      const lim = await limits({
        state: stateOf(akGuard, akMessages),
        calls: [nextCall],
        finishReason: 'tool_calls',
      });
      akGuard = lim.guard;
      const isCapture = step === 4;
      akMessages.push({
        id: `mak${step}`,
        role: 'tool',
        tool_call_id: nextCall.id,
        plugin: nextCall,
        content: `run ${step}`,
        pluginState: isCapture
          ? { images: [{ url: `frame-${step}.png` }] }
          : { _repeatSignal: { actionKey: 'act:3,6', hint: 'Try a screenshot.', resultKey: 'ok' } },
      });
      await record('reminder', { guard: akGuard, messages: akMessages }, reminder);
      if (step === 2 || step === 5) {
        await record(
          'limits',
          { state: stateOf(akGuard, akMessages), calls: [nextCall], finishReason: 'tool_calls' },
          limits,
        );
      }
    }

    // Polling signal suppresses unchanged reminders.
    let pollGuard: any;
    const pollMessages: any[] = [{ id: 'u', role: 'user', content: 'go' }];
    for (let step = 0; step < 4; step++) {
      const nextCall = {
        id: `pl${step}`,
        identifier: 'jobs',
        apiName: 'status',
        arguments: '{"jobId":"j1"}',
      };
      const lim = await limits({
        state: stateOf(pollGuard, pollMessages),
        calls: [nextCall],
        finishReason: 'tool_calls',
      });
      pollGuard = lim.guard;
      pollMessages.push({
        id: `mpl${step}`,
        role: 'tool',
        tool_call_id: nextCall.id,
        plugin: nextCall,
        content: 'running',
        pluginState: {
          _repeatSignal: { actionKey: 'status:j1', effect: 'polling', resultKey: 'running' },
        },
      });
      await record('reminder', { guard: pollGuard, messages: pollMessages }, reminder);
    }

    // Post-compression virtual_tail re-surfacing of active error/noop streaks.
    const postCompGuard = {
      counts: {},
      errorStreaks: { '["web","open"]': { count: 3, error: 'boom', uninterrupted: 3 } },
      noopStreaks: { '["board","patch"]': { count: 3, hint: 'Already done.', uninterrupted: 3 } },
    };
    await record(
      'reminder',
      {
        guard: postCompGuard,
        messages: [{ id: 'cg', role: 'compressedGroup', content: 'summary' }],
      },
      reminder,
    );
    await record(
      'reminder',
      {
        guard: postCompGuard,
        messages: [
          { id: 'cg', role: 'compressedGroup', content: 'summary' },
          {
            id: 't1',
            role: 'tool',
            tool_call_id: 'c1',
            plugin: { identifier: 'web', apiName: 'open', arguments: '{}' },
            content: 'err\n\n[Repeated failure] ...',
          },
          {
            id: 't2',
            role: 'tool',
            tool_call_id: 'c2',
            plugin: { identifier: 'board', apiName: 'patch', arguments: '{}' },
            content: 'ok\n\n[Repeated no-op] ...',
          },
        ],
      },
      reminder,
    );

    // Stale read does not reset error streak uninterrupted, while novel read does.
    const staleBase = await limits({
      state: stateOf({ counts: {}, pendingCallIds: ['rd0'] }, [
        { id: 'mrd0', role: 'tool', tool_call_id: 'rd0', plugin: dull, content: 'same' },
      ]),
      calls: [dull],
      finishReason: 'tool_calls',
    });
    const guardWithError = {
      ...staleBase.guard,
      errorStreaks: { '["web","open"]': { count: 3, error: 'boom', uninterrupted: 3 } },
    };
    await record(
      'failures',
      { guard: guardWithError, results: [{ call: dull, result: progressResult('same') }] },
      failures,
    );
    await record(
      'failures',
      { guard: guardWithError, results: [{ call: dull, result: progressResult('fresh') }] },
      failures,
    );
  }

  for (let i = 0; i < rounds * 5; i++) {
    let usage: any;
    let cost: any;
    for (let n = 0; n < int(3); n++)
      ({ usage, cost } = UsageCounter.accumulateLLM({
        usage,
        cost,
        provider: 'p',
        model: pick(['m', 'n']),
        modelUsage: modelUsage(),
      }));
    if (chance(0.4))
      ({ usage, cost } = UsageCounter.accumulateTool({
        usage,
        cost,
        toolName: 'web/search',
        executionTime: 5,
        success: false,
        toolCost: pick([0, 0.5]),
      }));
    if (cost) cost.calculatedAt = 'before';

    const list = chance(0.5) ? [] : calls(3);
    const messages = some(5, () =>
      pick([
        { id: 'u', role: 'user' },
        { id: 'u', role: 'user' },
        { id: 'x', role: 'assistant' },
        { role: 'tool' },
        { role: 'tool' },
        { role: 'assistant', tools: [{}] },
        { role: 'assistant', tools: [], tool_calls: [{}] },
        { role: 'assistantGroup', children: [{ id: 'y' }, { tools: [{}] }] },
        { role: 'supervisor', children: [{ children: [{ tool_calls: [] }] }] },
      ]),
    );
    const state = {
      ...stateOf(undefined, messages),
      usage,
      cost,
      origin: maybe({ sourceMessageId: () => pick(['u', 'u', 'gone']) }, 0.9),
    };
    const contextAccounting = pick([undefined, { total: 5 }]);
    await record(
      'final',
      { state, output: output(list), attempts: pick([undefined, 1, 3]), contextAccounting },
      async (input: any) => ({ ...(await finalize(input)), message: undefined }),
    );
    if (i % 10 === 0)
      await record(
        'final',
        {
          state: stateOf(
            { counts: {}, apiCalls: { '["web","search"]': 3 }, overBudgetRounds: 2 },
            [],
          ),
          output: output([{ id: 'c', identifier: 'web', apiName: 'search', arguments: '{}' }]),
        },
        async (input: any) => ({ ...(await finalize(input)), message: undefined }),
      );
    await record(
      'interrupted',
      { output: output(calls(1)), contextAccounting },
      async (input: any) => {
        let update: any = null;
        await persistInterruptedCallLlmResult({
          ...input,
          assistantMessageId: 'a',
          host: host({ update: async (_: string, value: any) => void (update = value) }),
        });
        return update;
      },
    );
    await record(
      'toolUsage',
      {
        usage,
        cost,
        toolName: pick(['web/search', 'files/read']),
        executionTime: pick(NUMBERS),
        success: chance(0.5),
        toolCost: pick([0, 0.25, 0.1]),
      },
      (input: any) => UsageCounter.accumulateTool(input),
    );
    await record('compressionUsage', { usage, durationMs: pick([0, 5, 1200.5]) }, (input: any) =>
      UsageCounter.accumulateCompression(
        UsageCounter.accumulateCompression(input.usage, input.durationMs),
        7,
      ),
    );
    const result = {
      content: 'x',
      success: chance(0.5),
      ...maybe({
        executionTime: () => pick([0, 12, null]),
        stop: () => pick([true, false]),
        workRegistration: () => ({ type: 'skill' }),
        state: () =>
          maybe(
            { type: () => 'blocked', phase: () => pick(['afterToolCall', 'beforeToolCall']) },
            0.8,
          ),
      }),
    };
    await record('resultMetadata', result, (input: any) => ({
      blocked: isBlockedBeforeExecution(input) === true,
      metadata: toolResultMetadata(input),
    }));
  }
  process.exit(0);
})();
