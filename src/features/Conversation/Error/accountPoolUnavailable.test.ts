import { ChatErrorType } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { readAccountPoolUnavailable } from './accountPoolUnavailable';

describe('readAccountPoolUnavailable', () => {
  it('reads the pool, reason and reset of a pool error', () => {
    expect(
      readAccountPoolUnavailable({
        body: {
          code: 'ACCOUNT_POOL_UNAVAILABLE',
          detail: 'x',
          poolId: 'pool-1',
          reason: 'exhausted',
          resetsAt: 42,
        },
        message: 'm',
        type: ChatErrorType.AccountPoolUnavailable,
      }),
    ).toEqual({
      code: 'ACCOUNT_POOL_UNAVAILABLE',
      poolId: 'pool-1',
      reason: 'exhausted',
      resetsAt: 42,
    });
  });

  it('leaves other errors and pool errors it cannot read to the generic card', () => {
    expect(
      readAccountPoolUnavailable({
        body: {},
        message: 'm',
        type: ChatErrorType.ServerAgentRuntimeError,
      }),
    ).toBeUndefined();
    expect(
      readAccountPoolUnavailable({
        body: { code: 'ACCOUNT_POOL_UNAVAILABLE', reason: 'unknown-reason' },
        message: 'm',
        type: ChatErrorType.AccountPoolUnavailable,
      }),
    ).toBeUndefined();
    expect(readAccountPoolUnavailable(undefined)).toBeUndefined();
  });
});
