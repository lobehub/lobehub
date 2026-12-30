import { describe, expect, it, vi } from 'vitest';

import { describeRelayFailure } from './heterogeneous-direct.service';

vi.mock('@/server/modules/ModelRuntime', () => ({
  initModelRuntimeFromServerConfig: vi.fn(),
  resolveServerDefaultHeterogeneousModel: vi.fn(),
}));

describe('describeRelayFailure gateway statuses', () => {
  // The CDN in front of the app replaces an origin 502 / 504 with its own page,
  // so a provider's gateway status is answered as a retryable 500 instead.
  it.each([502, 504])('answers a provider %s as a retryable 500', (status) => {
    expect(
      describeRelayFailure({
        error: { message: 'Upstream gateway failed', status },
        errorType: 'ProviderBizError',
      }),
    ).toMatchObject({ retryable: true, status: 500 });
  });
});
