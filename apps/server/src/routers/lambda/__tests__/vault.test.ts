// @vitest-environment node
import { requiredApiKeyScopeForTrpc } from '@lobechat/const';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/database/core/db-adaptor', () => ({
  getServerDB: vi.fn(function () {
    return {};
  }),
}));

const mocks = vi.hoisted(() => ({
  decide: vi.fn(),
  dismiss: vi.fn(),
  list: vi.fn(),
  request: vi.fn(),
}));

vi.mock('@/server/services/topicCredential', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  decideTopicCredentialRequest: mocks.decide,
  dismissTopicCredentialRequest: mocks.dismiss,
  listTopicCredentialRequests: mocks.list,
  requestTopicCredential: mocks.request,
}));

const { isPersonSession, vaultRouter } = await import('../vault');

const operationClaims = {
  aud: 'urn:lobehub:hetero-operation',
  capabilities: ['caller:act', 'vault:request'],
  exp: Math.floor(Date.now() / 1000) + 3600,
  iat: Math.floor(Date.now() / 1000),
  iss: 'urn:lobehub:internal',
  jti: 'jti-1',
  operation_id: 'op_run',
  purpose: 'hetero-operation',
  sub: 'user-1',
};

const runCaller = () =>
  vaultRouter.createCaller({ oidcAuth: operationClaims, serverDB: {}, userId: 'user-1' } as any);

const personCaller = (ctx: Record<string, unknown> = {}) =>
  vaultRouter.createCaller({ serverDB: {}, userId: 'user-1', ...ctx } as any);

const expectCode = async (promise: Promise<unknown>, code: TRPCError['code']) => {
  const error = await promise.catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(TRPCError);
  expect((error as TRPCError).code).toBe(code);
};

describe('vaultRouter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.request.mockResolvedValue({ requestId: 'creq_1' });
    mocks.decide.mockResolvedValue({ allowed: {}, requests: [] });
    mocks.list.mockResolvedValue({ allowed: {}, requests: [] });
  });

  describe('requestCredential', () => {
    it("posts with the run's own operation token, for its own run", async () => {
      await runCaller().requestCredential({
        key: 'GITHUB_TOKEN',
        messageId: 'msg_1',
        requestKey: 'k',
      });

      expect(mocks.request).toHaveBeenCalledWith(
        {},
        expect.objectContaining({
          claims: expect.objectContaining({ operation_id: 'op_run' }),
          key: 'GITHUB_TOKEN',
          messageId: 'msg_1',
          requestKey: 'k',
        }),
      );
    });

    it('refuses a token naming another run, and a login that is no run at all', async () => {
      await expectCode(
        runCaller().requestCredential({
          key: 'GITHUB_TOKEN',
          operationId: 'op_other',
          requestKey: 'k',
        }),
        'FORBIDDEN',
      );
      await expectCode(
        personCaller({ oidcAuth: { sub: 'user-1' } }).requestCredential({
          key: 'GITHUB_TOKEN',
          requestKey: 'k',
        }),
        'UNAUTHORIZED',
      );
      expect(mocks.request).not.toHaveBeenCalled();
    });
  });

  describe('answering a card', () => {
    it("lets the person's own session answer it", async () => {
      await personCaller().decideCredentialRequest({
        allow: true,
        requestId: 'creq_1',
        topicId: 'tpc_1',
      });

      expect(mocks.decide).toHaveBeenCalledWith(
        {},
        expect.objectContaining({
          allow: true,
          requestId: 'creq_1',
          topicId: 'tpc_1',
          userId: 'user-1',
        }),
      );
    });

    it('never lets the agent that asked answer it with any credential it can reach', async () => {
      // An API key, the `lh` login on the agent's machine, or the run's own token (which the
      // caller-token check refuses first when it cannot vouch for the run).
      for (const [ctx, code] of [
        [{ apiKeyScopes: null }, 'FORBIDDEN'],
        [{ oidcAuth: { sub: 'user-1' }, oidcClientId: 'lobehub-cli' }, 'FORBIDDEN'],
        [{ oidcAuth: operationClaims }, 'UNAUTHORIZED'],
      ] as const)
        await expectCode(
          personCaller(ctx).decideCredentialRequest({
            allow: true,
            requestId: 'creq_1',
            topicId: 'tpc_1',
          }),
          code,
        );
      expect(mocks.decide).not.toHaveBeenCalled();
    });
  });

  it('keeps every restricted API key and caller token off the card procedures', () => {
    for (const [path, type] of [
      ['vault.listCredentialRequests', 'query'],
      ['vault.decideCredentialRequest', 'mutation'],
      ['vault.dismissCredentialRequest', 'mutation'],
    ] as const)
      expect(requiredApiKeyScopeForTrpc(path, type)).toEqual({ blocked: true });
  });

  describe('isPersonSession', () => {
    it.each([
      ['a browser session', {}, true],
      [
        'the LobeHub desktop app',
        { oidcAuth: { sub: 'u' }, oidcClientId: 'lobehub-desktop' },
        true,
      ],
      ['the Lobot mobile app', { oidcAuth: { sub: 'u' }, oidcClientId: 'lobot-mobile' }, true],
      ['the lh CLI login', { oidcAuth: { sub: 'u' }, oidcClientId: 'lobehub-cli' }, false],
      ['an API key', { apiKeyScopes: ['*'] }, false],
      [
        "a run's token, whatever client it names",
        { oidcAuth: { purpose: 'hetero-operation', sub: 'u' }, oidcClientId: 'lobehub-desktop' },
        false,
      ],
    ])('%s → %s', (_, ctx, expected) => {
      expect(isPersonSession(ctx)).toBe(expected);
    });
  });
});
