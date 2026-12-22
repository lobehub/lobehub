import { describe, expect, it } from 'vitest';

import { chatTopicMetadataUpdateSchema } from '../topic/topic';
import {
  loopActionClaimInputSchema,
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
  it('requires command input appropriate to the command', () => {
    const key = { commandId: 'c', generation: 2 };
    expect(loopCommandInputSchema.safeParse({ ...key, kind: 'switch', model: 'm' }).success).toBe(
      false,
    );
    expect(
      loopCommandInputSchema.safeParse({ ...key, kind: 'switch', model: 'm', provider: 'p' })
        .success,
    ).toBe(true);
    expect(
      loopCommandInputSchema.safeParse({ ...key, kind: 'steer', text: 'try this' }).success,
    ).toBe(false);
    expect(
      loopCommandInputSchema.safeParse({ ...key, kind: 'followUp', text: 'please continue' })
        .success,
    ).toBe(false);
  });
  it('requires the original argument digest to claim an action', () => {
    const key = { claimId: 'c', target: 'tab', version: 1 };
    expect(loopActionClaimInputSchema.safeParse({ ...key, argsDigest: 'abc' }).success).toBe(false);
    expect(
      loopActionClaimInputSchema.safeParse({ ...key, argsDigest: '0'.repeat(64) }).success,
    ).toBe(true);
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
