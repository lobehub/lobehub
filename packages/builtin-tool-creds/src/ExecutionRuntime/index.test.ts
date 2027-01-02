import { describe, expect, it, vi } from 'vitest';

import { CREDENTIAL_ENVIRONMENT_PERMISSION_ERROR_TYPE } from '../injectResult';
import { CredsExecutionRuntime, type ICredsService } from './index';

const createCredsService = (overrides: Partial<ICredsService> = {}): ICredsService => ({
  getOAuthAuthorizeUrl: vi.fn(),
  getOAuthConnectionStatus: vi.fn(),
  injectCreds: vi.fn(),
  listCreds: vi.fn(),
  ...overrides,
});

describe('CredsExecutionRuntime.injectCredsToSandbox', () => {
  it('preserves permission preparation failures instead of reporting missing credentials, then succeeds on retry', async () => {
    const injectCreds = vi
      .fn()
      .mockRejectedValueOnce(new Error('Failed to prepare credential environment permissions'))
      .mockResolvedValueOnce({
        credentials: {
          env: { DC_CLI_TOKEN: 'dc******01', SHEAF_TOKEN: 'sh******02' },
        },
        envVarsByKey: {
          DC_CLI_TOKEN: ['DC_CLI_TOKEN'],
          SHEAF_TOKEN: ['SHEAF_TOKEN'],
        },
        notFound: [],
        success: true,
      });

    const runtime = new CredsExecutionRuntime(createCredsService({ injectCreds }), {
      sandboxReachable: true,
      topicId: 'topic-1',
      userId: 'user-1',
    });

    const first = await runtime.injectCredsToSandbox({ keys: ['DC_CLI_TOKEN'] });
    expect(first.success).toBe(false);
    expect(first.error).toEqual({
      message: 'Failed to prepare credential environment permissions',
      type: CREDENTIAL_ENVIRONMENT_PERMISSION_ERROR_TYPE,
    });
    expect(first.content).toContain('Failed to prepare credential environment permissions');
    expect(first.content).not.toMatch(/not found|missing/i);
    expect(first.content).toContain('Do not read, search for, or reuse any local');
    expect(first.state).toMatchObject({
      errorType: CREDENTIAL_ENVIRONMENT_PERMISSION_ERROR_TYPE,
      failedKeys: ['DC_CLI_TOKEN'],
      injected: [],
      notFound: [],
      success: false,
    });

    const retry = await runtime.injectCredsToSandbox({
      keys: ['DC_CLI_TOKEN', 'SHEAF_TOKEN'],
    });
    expect(retry.success).toBe(true);
    expect(retry.state).toMatchObject({
      failedKeys: [],
      injected: ['DC_CLI_TOKEN', 'SHEAF_TOKEN'],
      notFound: [],
      success: true,
    });
  });

  it('returns failure when the service resolves with success: false and no notFound keys', async () => {
    const injectCreds = vi.fn().mockResolvedValue({
      error: 'Failed to prepare credential environment permissions',
      notFound: [],
      success: false,
    });

    const runtime = new CredsExecutionRuntime(createCredsService({ injectCreds }), {
      sandboxReachable: true,
      topicId: 'topic-1',
      userId: 'user-1',
    });

    const output = await runtime.injectCredsToSandbox({ keys: ['DC_CLI_TOKEN'] });
    expect(output.success).toBe(false);
    expect(output.error?.type).toBe(CREDENTIAL_ENVIRONMENT_PERMISSION_ERROR_TYPE);
    expect(output.state?.failedKeys).toEqual(['DC_CLI_TOKEN']);
  });

  it('does not treat notFound-only results as injection environment failures', async () => {
    const injectCreds = vi.fn().mockResolvedValue({
      credentials: { env: {} },
      notFound: ['DC_CLI_TOKEN'],
      success: true,
    });

    const runtime = new CredsExecutionRuntime(createCredsService({ injectCreds }), {
      sandboxReachable: true,
      topicId: 'topic-1',
      userId: 'user-1',
    });

    const output = await runtime.injectCredsToSandbox({ keys: ['DC_CLI_TOKEN'] });
    expect(output.success).toBe(true);
    expect(output.error).toBeUndefined();
    expect(output.content).toContain('Not found: DC_CLI_TOKEN.');
    expect(output.content).not.toContain('Do not read, search for, or reuse any local');
    expect(output.state).toMatchObject({
      failedKeys: [],
      injected: [],
      notFound: ['DC_CLI_TOKEN'],
      success: false,
    });
  });
});
