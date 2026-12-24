import { describe, expect, it } from 'vitest';

import { chatTopicMetadataUpdateSchema } from '../topic/topic';
import {
  loopClaimInputSchema,
  loopCommandInputSchema,
  loopContextSchema,
  loopViewEventSchema,
} from './loop';

describe('loop v1 input validation', () => {
  it('preserves measured zeros and missing totals separately from calibrated estimates', () => {
    const context = {
      estimated: false,
      input: 300,
      provider: 'p',
      model: 'm',
      reserved: 100,
      remaining: 600,
      window: 1000,
      sections: [],
      calibration: {
        source: 'estimated',
        estimator: 'utf8',
        rawInput: 200,
        prediction: 290,
        samples: 4,
        confidence: 'calibrated',
        factor: 1.45,
        signedMedian: -0.04,
        p95RelativeError: 0.3,
      },
      usageSummary: {
        requests: 2,
        inputReports: 1,
        inputTokens: 300,
        estimatedInputTokens: 400,
        readReports: 1,
        readTokens: 0,
        readInputTokens: 300,
        unpairedReadReports: 1,
        unpairedReadTokens: 4,
        outputReports: 1,
        outputTokens: 0,
        estimatedOutputReports: 1,
        estimatedOutputTokens: 3,
        hitRate: 0,
        writeReports: 0,
        costReports: 1,
        costMicros: 0,
      },
    };
    expect(loopContextSchema.parse(context)).toEqual(context);
    expect(
      loopContextSchema.safeParse({
        ...context,
        usageSummary: { ...context.usageSummary, hitRate: 1.01 },
      }).success,
    ).toBe(false);
  });
  it('only allows setting a topic harness in the forward direction', () => {
    expect(chatTopicMetadataUpdateSchema.parse({ harness: 'go-v1' })).toEqual({ harness: 'go-v1' });
    expect(chatTopicMetadataUpdateSchema.safeParse({ harness: 'legacy' }).success).toBe(false);
    expect(chatTopicMetadataUpdateSchema.safeParse({ harness: null }).success).toBe(false);
  });
  it('only accepts commands about the turn itself', () => {
    const commandId = 'c';
    const accepts = (command: object) =>
      loopCommandInputSchema.safeParse({ commandId, ...command }).success;
    expect(accepts({ kind: 'stop' })).toBe(true);
    expect(accepts({ kind: 'switch', model: 'm', provider: 'p' })).toBe(true);
    expect(accepts({ kind: 'switch', model: 'm' })).toBe(false);
    // Messages reach a turn in the way they reach the previous engine.
    expect(accepts({ kind: 'steer', text: 'try this' })).toBe(false);
    expect(accepts({ kind: 'followUp', text: 'please continue' })).toBe(false);
  });
  it('requires a window to name itself to claim a call', () => {
    const claim = { clientId: 'window', dispatchId: 'answer/0', turnId: 't' };
    expect(loopClaimInputSchema.safeParse(claim).success).toBe(true);
    expect(loopClaimInputSchema.safeParse({ ...claim, clientId: '' }).success).toBe(false);
  });
  it('rejects replay cursors with lossy precision', () => {
    const frame = {
      baseRev: 1,
      entity: 'turn',
      entityVersion: 1,
      epoch: 1,
      eventId: 'e',
      generation: 1,
      kind: 'turn.updated',
      payload: {},
      scope: 'owner',
      turn: 't',
      viewSeq: 4,
    };
    expect(loopViewEventSchema.parse(frame)).toEqual(frame);
    expect(
      loopViewEventSchema.safeParse({ ...frame, viewSeq: Number.MAX_SAFE_INTEGER + 1 }).success,
    ).toBe(false);
  });
});
