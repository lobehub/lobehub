import { expect, it } from 'vitest';

import type { ProjectionCursor } from '@/server/modules/AgentLoop/proto/plan_pb';

import { type AttemptBoundary, evidenceFor } from './modelEvidence';

function sample(ms: number[]) {
  const order = [...ms].sort((a, b) => a - b);
  const sum = ms.reduce((a, b) => a + b, 0);
  const quantile = (p: number) => order[Math.ceil(p * ms.length) - 1] ?? 0;
  return {
    count: ms.length,
    sum,
    mean: ms.length ? sum / ms.length : 0,
    p50: quantile(0.5),
    p95: quantile(0.95),
    p99: quantile(0.99),
    max: order.at(-1) ?? 0,
  };
}

// Standalone diagnostic cost only. Payload construction, inference, provider
// JSON, billing and history lookup are deliberately outside the measured zone.
// A handoff clears all adapter prefix state except the portable digest cursor.
function replay(steps: number, repetition: number, trace: boolean) {
  const payload: NonNullable<AttemptBoundary['payload']> = {
    model: 'model',
    messages: [{ role: 'user', content: 'baseline' + 'p'.repeat(128 * 1024) }],
  };
  const all: number[] = [],
    handoff: number[] = [],
    warm: number[] = [],
    unreferenced: number[] = [];
  let base: ProjectionCursor | undefined;
  let bytes = 0,
    fullHandoffBytes = 0;
  for (let i = 0; i < steps; i++) {
    const cold = steps === 816 && i > 0 && i % 60 === 0;
    const input: AttemptBoundary = {
      digest: 'digest-' + i,
      diagnostics: {},
      called: true,
      output: true,
      route: 'route',
      trace,
      payload,
      base,
      prefix:
        base && !cold
          ? {
              count: base.count,
              digest: base.requestDigest,
              projectionDigest: base.projectionDigest,
            }
          : undefined,
    };
    const started = performance.now();
    const evidence = evidenceFor(input);
    const elapsed = performance.now() - started;
    all.push(elapsed);
    if (cold) handoff.push(elapsed);
    else if (i) warm.push(elapsed);
    bytes += Buffer.byteLength(evidence.requestJson);
    if (trace) {
      if (
        i > 0 &&
        (evidence.retainedMessages !== i || evidence.messageBaseDigest !== base?.requestDigest)
      )
        throw new Error('missed evidence prefix at ' + i);
      if (cold) {
        const full = { ...input, base: undefined };
        const before = performance.now();
        const baseline = evidenceFor(full);
        unreferenced.push(performance.now() - before);
        fullHandoffBytes += Buffer.byteLength(baseline.requestJson);
        expect(evidence.projectionCursor).toEqual(baseline.projectionCursor);
      }
      base = evidence.projectionCursor;
    } else if (evidence.projectionCursor || evidence.requestJson)
      throw new Error('disabled trace emitted payload');
    payload.messages.push({
      role: 'assistant',
      content: i.toString().padStart(8, '0') + 'x'.repeat(4088),
    });
  }
  expect(handoff).toHaveLength(steps === 816 ? 13 : 0);
  return {
    steps,
    repetition,
    trace,
    bytes,
    fullHandoffBytes,
    all: sample(all),
    warm: sample(warm),
    handoff: sample(handoff),
    unreferenced: sample(unreferenced),
  };
}

it.skipIf(process.env.LOOP_TRACE_PROFILE !== '1')(
  'profiles adapter evidence with and without cursor reuse',
  () => {
    for (let repetition = 0; repetition < 3; repetition++) {
      for (const steps of [3, 12, 50, 100, 200, 300, 400, 500, 552, 640, 816, 866, 980]) {
        for (const enabled of repetition % 2 ? [false, true] : [true, false]) {
          const result = replay(steps, repetition, enabled);
          console.info('EVIDENCE_PROFILE ' + JSON.stringify(result));
        }
      }
    }
  },
  120_000,
);
