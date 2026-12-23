import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LOGIN_TOKEN_METER_NAME, LOGIN_TOKENS_METRIC, recordLoginToken } from '.';

const mocks = vi.hoisted(() => {
  const add = vi.fn();
  const createCounter = vi.fn(() => ({ add }));
  return { add, createCounter, getMeter: vi.fn(() => ({ createCounter })) };
});

vi.mock('@opentelemetry/api', () => ({
  diag: { error: vi.fn() },
  metrics: { getMeter: mocks.getMeter },
}));

describe('login token metric', () => {
  beforeEach(() => {
    mocks.add.mockReset();
  });

  it('counts a token with only the bounded attributes', () => {
    const metric = { kind: 'access', surface: 'trpc', verdict: 'pass' } as const;
    recordLoginToken({ ...metric, clientId: 'https://client.test' } as typeof metric);

    expect(mocks.getMeter).toHaveBeenCalledWith(LOGIN_TOKEN_METER_NAME);
    expect(mocks.createCounter).toHaveBeenCalledWith(LOGIN_TOKENS_METRIC, expect.anything());
    expect(mocks.add).toHaveBeenCalledWith(1, metric);
  });

  it('swallows telemetry errors so the login is unaffected', () => {
    mocks.add.mockImplementationOnce(() => {
      throw new Error('otel unavailable');
    });

    expect(() =>
      recordLoginToken({ kind: 'unknown', surface: 'unknown', verdict: 'purpose_unknown' }),
    ).not.toThrow();
  });
});
