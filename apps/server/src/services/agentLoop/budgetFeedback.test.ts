import { describe, expect, it } from 'vitest';

import { canCompactAfterFailure } from './budgetFeedback';

const provider = { source: 'provider', repairs: 2 } as const;
const estimated = { source: 'estimated', repairs: 0, input: 401, limit: 400 } as const;

describe('manual compact-and-retry recovery', () => {
  it('requires explicit overflow evidence for a terminal context budget failure', () => {
    for (const reason of [
      'error',
      'budget',
      'invalid_context',
      'plan_changed',
      'context_length_exceeded',
      '400',
    ]) {
      expect(canCompactAfterFailure({}, reason, provider)).toBe(false);
      expect(canCompactAfterFailure({}, reason, estimated)).toBe(false);
    }
    expect(canCompactAfterFailure({}, 'context_budget')).toBe(false);
    expect(canCompactAfterFailure({}, 'context_budget', { ...estimated, input: 400 })).toBe(false);
    expect(canCompactAfterFailure({}, 'context_budget', { ...estimated, limit: undefined })).toBe(
      false,
    );
    expect(canCompactAfterFailure({}, 'context_budget', provider)).toBe(true);
    expect(canCompactAfterFailure({}, 'context_budget', estimated)).toBe(true);
  });

  it('does not offer owner operations for a shared or external session', () => {
    const agentShare = { agentId: 'agent', shareId: 'share', visitorUserId: 'visitor' };
    const external = {
      agentType: 'codex',
      deviceId: 'device',
      binding: 'session',
      sessionId: 'session',
      assistantId: 'reply',
      tailId: 'reply',
      committedSeq: 0,
      lastStepIndex: 0,
    };
    expect(canCompactAfterFailure({ agentShare }, 'context_budget', provider)).toBe(false);
    expect(canCompactAfterFailure({ external }, 'context_budget', estimated)).toBe(false);
  });
});
