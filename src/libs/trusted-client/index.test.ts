import { buildTrustedClientPayload, createTrustedClientToken } from '@lobehub/market-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { TrustedClientUnavailableError } from './errors';
import {
  generateTrustedClientToken,
  isSyntheticTrustedClientUserId,
  isTrustedClientEnabled,
} from './index';

const { appEnv, issuer } = vi.hoisted(() => ({
  appEnv: {} as { MARKET_TRUSTED_CLIENT_ID?: string; MARKET_TRUSTED_CLIENT_SECRET?: string },
  issuer: { current: undefined as ((userInfo: unknown) => Promise<string>) | undefined },
}));

vi.mock('@/envs/app', () => ({ appEnv }));

vi.mock('@/business/server/trustedClient/tokenIssuer', () => ({
  getTrustedClientTokenIssuer: () => issuer.current,
}));

vi.mock('@lobehub/market-sdk', () => ({
  buildTrustedClientPayload: vi.fn((params) => ({ ...params, nonce: 'n', timestamp: 0 })),
  createTrustedClientToken: vi.fn(() => 'signed-token'),
}));

beforeEach(() => {
  vi.clearAllMocks();
  appEnv.MARKET_TRUSTED_CLIENT_ID = 'client-id';
  appEnv.MARKET_TRUSTED_CLIENT_SECRET = 'client-secret';
  issuer.current = undefined;
});

describe('isSyntheticTrustedClientUserId', () => {
  it('flags eval_ and qstash_smoke_ prefixed ids', () => {
    expect(isSyntheticTrustedClientUserId('eval_123')).toBe(true);
    expect(isSyntheticTrustedClientUserId('qstash_smoke_abc')).toBe(true);
  });

  it('does not flag real user ids or near-misses', () => {
    expect(isSyntheticTrustedClientUserId('user_2abc')).toBe(false);
    // "evaluator_" starts with "eval" but not the "eval_" prefix
    expect(isSyntheticTrustedClientUserId('evaluator_1')).toBe(false);
    // prefix must be at the start
    expect(isSyntheticTrustedClientUserId('abc-eval_1')).toBe(false);
  });
});

describe('generateTrustedClientToken', () => {
  it('returns undefined for synthetic eval/smoke userIds without signing', async () => {
    expect(await generateTrustedClientToken({ userId: 'eval_xyz' })).toBeUndefined();
    expect(await generateTrustedClientToken({ userId: 'qstash_smoke_1' })).toBeUndefined();
    expect(buildTrustedClientPayload).not.toHaveBeenCalled();
    expect(createTrustedClientToken).not.toHaveBeenCalled();
  });

  it('signs a token for a real userId', async () => {
    const token = await generateTrustedClientToken({ email: 'a@b.com', userId: 'user_real' });

    expect(token).toBe('signed-token');
    expect(buildTrustedClientPayload).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: 'client-id', userId: 'user_real' }),
    );
    expect(createTrustedClientToken).toHaveBeenCalledWith(expect.anything(), 'client-secret');
  });

  // The claim is what the execution plane routes a persistent sandbox on, so it
  // has to be covered by the signature — a caller must not be able to supply it
  // alongside the token.
  it('signs the sandbox workspace claim into the payload', async () => {
    await generateTrustedClientToken({
      email: 'a@b.com',
      sandboxStorage: { key: 'ws-user_real', quotaBytes: 2048 },
      userId: 'user_real',
    });

    expect(createTrustedClientToken).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxStorage: { key: 'ws-user_real', quotaBytes: 2048 } }),
      'client-secret',
    );
  });

  // The published SDK builder has no parameter for it, so the field is attached
  // afterwards; passing it in would be silently dropped.
  it('does not route the claim through the SDK payload builder', async () => {
    await generateTrustedClientToken({
      sandboxStorage: { key: 'ws-user_real', quotaBytes: 2048 },
      userId: 'user_real',
    });

    expect(buildTrustedClientPayload).toHaveBeenCalledWith(
      expect.not.objectContaining({ sandboxStorage: expect.anything() }),
    );
  });

  // Free tier is the overwhelming majority of tokens; leaving the key out keeps
  // them exactly as they are today rather than carrying an explicit null.
  it('omits the claim entirely when there is no entitlement', async () => {
    await generateTrustedClientToken({ sandboxStorage: null, userId: 'user_real' });

    const [payload] = vi.mocked(createTrustedClientToken).mock.calls[0];
    expect(payload).not.toHaveProperty('sandboxStorage');
  });

  // Market sizes the account's one-shot run concurrency from this claim, so it
  // must be signed — and absent unless a plan grants something.
  it('signs the sandbox run concurrency claim only when one is granted', async () => {
    await generateTrustedClientToken({ sandboxRun: { maxConcurrency: 5 }, userId: 'user_real' });

    expect(createTrustedClientToken).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxRun: { maxConcurrency: 5 } }),
      'client-secret',
    );
    expect(buildTrustedClientPayload).toHaveBeenCalledWith(
      expect.not.objectContaining({ sandboxRun: expect.anything() }),
    );

    vi.mocked(createTrustedClientToken).mockClear();
    await generateTrustedClientToken({ sandboxRun: null, userId: 'user_real' });
    await generateTrustedClientToken({ userId: 'user_real' });

    for (const [payload] of vi.mocked(createTrustedClientToken).mock.calls) {
      expect(payload).not.toHaveProperty('sandboxRun');
    }
  });

  it('returns undefined when neither an issuer nor a shared secret is configured', async () => {
    appEnv.MARKET_TRUSTED_CLIENT_SECRET = undefined;

    expect(await generateTrustedClientToken({ userId: 'user_real' })).toBeUndefined();
  });
});

describe('with a token issuer', () => {
  const issue = vi.fn(async (_userInfo: unknown) => 'issued-token');

  beforeEach(() => {
    issue.mockReset().mockResolvedValue('issued-token');
    issuer.current = issue;
  });

  it('is enabled without a shared secret', () => {
    appEnv.MARKET_TRUSTED_CLIENT_ID = undefined;
    appEnv.MARKET_TRUSTED_CLIENT_SECRET = undefined;

    expect(isTrustedClientEnabled()).toBe(true);
    issuer.current = undefined;
    expect(isTrustedClientEnabled()).toBe(false);
  });

  it('gets the token from the issuer and does not sign with the shared secret', async () => {
    const userInfo = { email: 'a@b.com', userId: 'user_real', workspaceId: 'ws_1' };

    expect(await generateTrustedClientToken(userInfo)).toBe('issued-token');
    expect(issue).toHaveBeenCalledWith(userInfo);
    expect(createTrustedClientToken).not.toHaveBeenCalled();
  });

  it('asks for no token for synthetic userIds', async () => {
    expect(await generateTrustedClientToken({ userId: 'eval_xyz' })).toBeUndefined();
    expect(issue).not.toHaveBeenCalled();
  });

  // The secret may still be configured. Using it here would hide that the issuer is down and
  // keep a credential in use that is meant to be retired.
  it('fails, and does not fall back to the shared secret, when the issuer fails', async () => {
    const reason = new Error('connect ECONNREFUSED');
    issue.mockRejectedValue(reason);

    const error = await generateTrustedClientToken({ userId: 'user_real' }).catch((e) => e);

    expect(error).toBeInstanceOf(TrustedClientUnavailableError);
    expect(error.cause).toBe(reason);
    expect(createTrustedClientToken).not.toHaveBeenCalled();
  });
});
