import { describe, expect, it } from 'vitest';

import {
  createFeishuCliFlowState,
  feishuCliFlowReducer,
  getFeishuCliFailure,
  getInitialFeishuCliStep,
  isCliConnectorRow,
} from './flow';

describe('isCliConnectorRow', () => {
  it('matches the builtin row a CLI connector flow created', () => {
    expect(isCliConnectorRow({ identifier: 'feishu', sourceType: 'builtin' })).toBe(true);
  });

  it('leaves MCP and other builtin rows alone', () => {
    expect(isCliConnectorRow({ identifier: 'feishu', sourceType: 'custom' })).toBe(false);
    expect(isCliConnectorRow({ identifier: 'web-browsing', sourceType: 'builtin' })).toBe(false);
  });
});

describe('getInitialFeishuCliStep', () => {
  it('creates an app when there is none, and only authorizes an existing one', () => {
    expect(getInitialFeishuCliStep('none')).toBe('app');
    expect(getInitialFeishuCliStep('connected')).toBe('app');
    expect(getInitialFeishuCliStep('pending')).toBe('user');
    expect(getInitialFeishuCliStep('expired')).toBe('user');
  });
});

describe('feishuCliFlowReducer', () => {
  const start = createFeishuCliFlowState('app');

  it('keeps the same state for a plain pending answer', () => {
    const next = feishuCliFlowReducer(start, {
      result: { brand: 'feishu', status: 'pending' },
      step: 'app',
      type: 'polled',
    });
    expect(next).toBe(start);
  });

  it('follows a Lark tenant and counts slow_down answers', () => {
    const lark = feishuCliFlowReducer(start, {
      result: { brand: 'lark', status: 'pending' },
      step: 'app',
      type: 'polled',
    });
    expect(lark.brand).toBe('lark');
    const slowed = feishuCliFlowReducer(lark, {
      result: { brand: 'lark', slowDown: true, status: 'pending' },
      step: 'app',
      type: 'polled',
    });
    expect(slowed.slowDowns).toBe(1);
  });

  it('moves to authorizing with a fresh session once the app is created', () => {
    const slowed = { ...start, slowDowns: 2 };
    const next = feishuCliFlowReducer(slowed, {
      result: { brand: 'lark', connectorId: 'c1', status: 'success' },
      step: 'app',
      type: 'polled',
    });
    expect(next).toEqual({ attempt: 1, brand: 'lark', done: false, slowDowns: 0, step: 'user' });
  });

  it('finishes when the user authorizes, and ignores answers for a step it left', () => {
    const user = createFeishuCliFlowState('user');
    const stale = feishuCliFlowReducer(user, {
      result: { connectorId: 'c1', status: 'success' },
      step: 'app',
      type: 'polled',
    });
    expect(stale).toBe(user);

    const done = feishuCliFlowReducer(user, {
      result: { connectorId: 'c1', status: 'success' },
      step: 'user',
      type: 'polled',
    });
    expect(done.done).toBe(true);
    expect(
      feishuCliFlowReducer(done, {
        result: { connectorId: 'c1', status: 'success' },
        step: 'user',
        type: 'polled',
      }),
    ).toBe(done);
  });

  it('leaves failures to the poll result', () => {
    const next = feishuCliFlowReducer(start, {
      result: { status: 'expired' },
      step: 'app',
      type: 'polled',
    });
    expect(next).toBe(start);
  });

  it('regenerates the current step and starts over from creating the app', () => {
    const user = { ...createFeishuCliFlowState('user'), brand: 'lark' as const, slowDowns: 1 };
    expect(feishuCliFlowReducer(user, { type: 'regenerate' })).toEqual({
      ...user,
      attempt: 1,
      slowDowns: 0,
    });
    expect(feishuCliFlowReducer(user, { type: 'startOver' })).toEqual({
      attempt: 1,
      brand: 'feishu',
      done: false,
      slowDowns: 0,
      step: 'app',
    });
  });
});

describe('getFeishuCliFailure', () => {
  it('reports a failed request as an error', () => {
    expect(getFeishuCliFailure({ beginFailed: true, pollFailed: false })).toBe('error');
    expect(getFeishuCliFailure({ beginFailed: false, pollFailed: true })).toBe('error');
  });

  it('reports what Feishu answered', () => {
    for (const status of ['denied', 'expired', 'error'] as const)
      expect(getFeishuCliFailure({ beginFailed: false, poll: { status }, pollFailed: false })).toBe(
        status,
      );
  });

  it('is undefined while waiting or after success', () => {
    expect(getFeishuCliFailure({ beginFailed: false, pollFailed: false })).toBeUndefined();
    expect(
      getFeishuCliFailure({
        beginFailed: false,
        poll: { status: 'pending' },
        pollFailed: false,
      }),
    ).toBeUndefined();
  });
});
