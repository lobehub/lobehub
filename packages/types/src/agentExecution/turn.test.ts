import { describe, expect, it } from 'vitest';

import { chatTopicMetadataUpdateSchema } from '../topic/topic';
import {
  loopClaimInputSchema,
  loopCommandInputSchema,
  loopContextSchema,
  loopViewEventSchema,
} from './loop';

describe('loop v1 input validation', () => {
  it('keeps counts of zero, and refuses impossible ones', () => {
    const context = {
      estimated: false,
      input: 300,
      model: 'm',
      provider: 'p',
      remaining: 600,
      reserved: 100,
      sections: [],
      usage: { inputCachedTokens: 0, totalInputTokens: 300 },
      window: 1000,
    };
    expect(loopContextSchema.parse(context)).toEqual(context);
    expect(
      loopContextSchema.safeParse({ ...context, usage: { totalOutputTokens: -1 } }).success,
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
