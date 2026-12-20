import type { ModelRuntimeDiagnostics } from '@lobechat/model-runtime';
import type { LoopAttemptTiming } from '@lobechat/types';
import { afterEach, expect, it, vi } from 'vitest';

import { finishTiming, noteOutput } from './attemptTiming';

afterEach(() => {
  vi.useRealTimers();
});

it('keeps native request, first output, first text and completion boundaries separate', () => {
  vi.useFakeTimers();
  const t: LoopAttemptTiming = { adapterReceivedAtMs: 1, admittedAtMs: 3 };
  for (const [kind, ms] of [
    ['reasoning', 13],
    ['tool', 14],
    ['text', 16],
    ['text', 17],
  ] as const) {
    vi.setSystemTime(ms);
    noteOutput(t, kind);
  }
  vi.setSystemTime(20);
  const diagnostics = {
    providerRequest: { apiMode: 'test', payload: { key: 'never-return' }, sentAt: 8 },
    providerResponse: {
      apiMode: 'test',
      droppedEventCount: 0,
      eventCount: 1,
      eventCounts: {},
      events: [],
      hasNonWhitespaceText: true,
      hasNonWhitespaceThinking: true,
      rawEvents: [],
      signatureChars: 0,
      terminalEventReceived: true,
      textChars: 2,
      thinkingChars: 1,
      toolInputChars: 1,
      toolUseCount: 1,
      responseReceivedAt: 9,
      firstEventAt: 10,
      firstNonWhitespaceOutputAt: 12,
      completedAt: 19,
      headers: { authorization: 'never-return' },
    },
  } satisfies ModelRuntimeDiagnostics;
  const actual = finishTiming(t, diagnostics, 6);
  expect(actual).toMatchObject({
    runtimeCalledAtMs: 6,
    providerSentAtMs: 8,
    providerResponseAtMs: 9,
    providerFirstEventAtMs: 10,
    providerFirstOutputAtMs: 12,
    firstUsefulAtMs: 13,
    firstTextAtMs: 16,
    lastUsefulAtMs: 17,
    providerCompletedAtMs: 19,
    evidenceReadyAtMs: 20,
  });
  expect(JSON.stringify(actual)).not.toContain('never-return');
});

it('leaves missing native readings blank for runtimes that expose callbacks only', () => {
  const result = finishTiming({ firstTextAtMs: 18 }, {}, 7);
  expect(result.runtimeCalledAtMs).toBe(7);
  expect(result.providerSentAtMs).toBeUndefined();
  expect(result.providerResponseAtMs).toBeUndefined();
  expect(result.providerFirstOutputAtMs).toBeUndefined();
});
