/** Repeat-signal parity cases recorded for Go pkg/agentruntime replies tests. */
const { load, record } = require('./kit.cts');

const { buildRepeatGuardReminder } = load(
  'packages/agent-runtime/src/utils/toolCallRepeatGuard.ts',
);

export interface RepeatSignalRecorderContext {
  dull: Record<string, unknown>;
  failures: (input: any) => any;
  limits: (input: any) => Promise<any>;
  stateOf: (guard: any, messages: any[]) => any;
}

const recordRepeatSignals = async ({
  dull,
  failures,
  limits,
  stateOf,
}: RepeatSignalRecorderContext) => {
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
    guard = structuredClone(failures(failIn).guard);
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
    vGuard = structuredClone(failures(failIn).guard);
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

  // Scoped stuckActionKey: recovery subcommand passes while same-scope subcommand stops.
  const scopedSeed = await limits({
    state: stateOf({ counts: {}, pendingCallIds: ['sc0'] }, [
      {
        id: 'msc0',
        role: 'tool',
        tool_call_id: 'sc0',
        plugin: {
          identifier: 'ui',
          apiName: 'run',
          arguments: '{"argv":["input.clickPoint","--x","100"]}',
        },
        content: 'ok',
        pluginState: {
          _repeatSignal: {
            actionKey: 'input.clickPoint|3,6',
            resultKey: 'ok',
            scope: 'input.clickPoint',
          },
        },
      },
    ]),
    calls: [],
    finishReason: 'tool_calls',
  });
  const scopedSig = Object.keys(scopedSeed.guard.staleResults)[0];
  const scopedBaseGuard = {
    counts: {},
    pendingCallIds: ['sc1'],
    staleResults: {
      [scopedSig]: {
        ...scopedSeed.guard.staleResults[scopedSig],
        unchanged: 11,
      },
    },
  };
  const scopedMsgs = [
    {
      id: 'msc0',
      role: 'tool',
      tool_call_id: 'sc0',
      plugin: {
        identifier: 'ui',
        apiName: 'run',
        arguments: '{"argv":["input.clickPoint","--x","100"]}',
      },
      content: 'ok',
    },
    {
      id: 'msc1',
      role: 'tool',
      tool_call_id: 'sc1',
      plugin: {
        identifier: 'ui',
        apiName: 'run',
        arguments: '{"argv":["input.clickPoint","--x","101"]}',
      },
      content: 'ok',
      pluginState: {
        _repeatSignal: {
          actionKey: 'input.clickPoint|3,6',
          resultKey: 'ok',
          scope: 'input.clickPoint',
        },
      },
    },
  ];
  await record(
    'limits',
    {
      state: stateOf(scopedBaseGuard, scopedMsgs),
      calls: [
        {
          id: 'sc-recover',
          identifier: 'ui',
          apiName: 'run',
          arguments: '{"argv":["display.captureRegion"],"reasoning":"input.clickPoint stuck"}',
        },
      ],
      finishReason: 'tool_calls',
    },
    limits,
  );
  await record(
    'limits',
    {
      state: stateOf(scopedBaseGuard, scopedMsgs),
      calls: [
        {
          id: 'sc-repeat',
          identifier: 'ui',
          apiName: 'run',
          arguments: '{"argv":["input.clickPoint","--x","102"]}',
        },
      ],
      finishReason: 'tool_calls',
    },
    limits,
  );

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
};

module.exports = { recordRepeatSignals };
