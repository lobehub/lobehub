import { describe, expect, it, vi } from 'vitest';

import { createEvalToolGateHook } from './evalToolGateHook';

const isBlocked = async (allowedTools: string[], identifier: string) => {
  const mock = vi.fn();
  await createEvalToolGateHook(allowedTools).handler?.({
    apiName: 'calculate',
    identifier,
    mock,
  } as never);
  return mock.mock.calls.length > 0;
};

describe('createEvalToolGateHook', () => {
  it('runs a renamed builtin that the case lists by its old id', async () => {
    expect(await isBlocked(['lobe-calculator'], 'builtin-calculator')).toBe(false);
  });

  it('runs a mock bound under the old id', async () => {
    expect(await isBlocked(['lobe-calculator'], 'lobe-calculator')).toBe(false);
  });

  it('refuses a tool outside the list', async () => {
    expect(await isBlocked(['lobe-calculator'], 'builtin-webhook')).toBe(true);
  });
});
