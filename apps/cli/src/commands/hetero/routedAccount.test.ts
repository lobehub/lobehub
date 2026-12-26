import { describe, expect, it, vi } from 'vitest';

import { reportRoutedAccount } from './routedAccount';

const clientWith = (mutate: ReturnType<typeof vi.fn>) => ({
  aiAgent: { reportHeteroRunAccount: { mutate } },
});

describe('reportRoutedAccount', () => {
  it('reports the account the device routed the run to', () => {
    const mutate = vi.fn().mockResolvedValue({ recorded: true });

    reportRoutedAccount(clientWith(mutate), 'op-1', { LOBEHUB_ROUTED_ACCOUNT_ID: 'ext-acc-2' });

    expect(mutate).toHaveBeenCalledWith({ externalAccountId: 'ext-acc-2', operationId: 'op-1' });
  });

  it('stays quiet for a run the device did not route', () => {
    const mutate = vi.fn();

    reportRoutedAccount(clientWith(mutate), 'op-1', {});

    expect(mutate).not.toHaveBeenCalled();
  });

  it('never fails the run when the report is refused', async () => {
    const mutate = vi.fn().mockRejectedValue(new Error('offline'));

    expect(() =>
      reportRoutedAccount(clientWith(mutate), 'op-1', { LOBEHUB_ROUTED_ACCOUNT_ID: 'ext' }),
    ).not.toThrow();
    await Promise.resolve();
  });
});
