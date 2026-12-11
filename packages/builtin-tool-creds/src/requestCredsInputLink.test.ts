import { afterEach, describe, expect, it, vi } from 'vitest';

import { CredsExecutionRuntime, type ICredsService } from './ExecutionRuntime';
import {
  buildCredsInputLinkUrl,
  buildRequestCredsInputLinkResult,
  CREDS_INPUT_LINK_PATH,
} from './requestCredsInputLink';

const args = {
  fieldNames: ['FEISHU_APP_SECRET'],
  key: 'feishu-app',
  name: 'Feishu App Secret',
  type: 'kv-env' as const,
};

const baseService: ICredsService = {
  getOAuthAuthorizeUrl: vi.fn(),
  getOAuthConnectionStatus: vi.fn(),
  injectCreds: vi.fn(),
  listCreds: vi.fn(),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('buildCredsInputLinkUrl', () => {
  it('joins the app url and the token without a double slash', () => {
    expect(buildCredsInputLinkUrl('https://app.example.com/', 'a b')).toBe(
      `https://app.example.com${CREDS_INPUT_LINK_PATH}?token=a%20b`,
    );
  });
});

describe('buildRequestCredsInputLinkResult', () => {
  it('gives the agent the link to send and says the credential is not saved yet', () => {
    const expiresAt = Date.now() + 60 * 60 * 1000;
    const result = buildRequestCredsInputLinkResult(args, {
      expiresAt,
      url: 'https://app.example.com/creds-request?token=t1',
    });

    expect(result.success).toBe(true);
    expect(result.content).toContain('https://app.example.com/creds-request?token=t1');
    expect(result.content).toContain('not saved yet');
    expect(result.content).toContain('60 minutes');
    expect(result.state).toEqual({
      expiresAt,
      key: 'feishu-app',
      url: 'https://app.example.com/creds-request?token=t1',
    });
  });
});

describe('CredsExecutionRuntime.requestCredsInputLink', () => {
  it('stores the request and returns its link', async () => {
    vi.stubEnv('APP_URL', 'https://lobe.example.com');
    const createCredsInputRequest = vi.fn(async () => ({
      expiresAt: Date.now() + 3_600_000,
      token: 'tok',
    }));
    const runtime = new CredsExecutionRuntime({ ...baseService, createCredsInputRequest });

    const result = await runtime.requestCredsInputLink(args);

    expect(createCredsInputRequest).toHaveBeenCalledWith(args);
    expect(result.success).toBe(true);
    expect(result.content).toContain('https://lobe.example.com/creds-request?token=tok');
  });

  it('refuses where no link can be served, without asking for the secret in chat', async () => {
    const runtime = new CredsExecutionRuntime(baseService);

    const result = await runtime.requestCredsInputLink(args);

    expect(result.success).toBe(false);
    expect(result.content).toContain('Do not ask for the secret in the chat');
  });

  it('reports a storage failure as a failed call', async () => {
    const runtime = new CredsExecutionRuntime({
      ...baseService,
      createCredsInputRequest: vi.fn(async () => {
        throw new Error('Redis unavailable');
      }),
    });

    const result = await runtime.requestCredsInputLink(args);

    expect(result.success).toBe(false);
    expect(result.error?.type).toBe('CreateCredsInputLinkFailed');
  });
});
