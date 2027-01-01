// @vitest-environment node
import { HostService } from '@lobechat/proto/api/host';
import { StatsService } from '@lobechat/proto/api/stats';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { GO_API_METHODS } from '@/libs/trpc/goApi/methods';
import { createContextInner } from '@/libs/trpc/lambda/context';
import { lambdaRouter } from '@/server/routers/lambda';

import { goApiHost } from './host';

const mocks = vi.hoisted(() => ({ createLambdaContext: vi.fn() }));
vi.mock('@/libs/trpc/lambda/context', async (original) => ({
  ...(await original<object>()),
  createLambdaContext: mocks.createLambdaContext,
}));
vi.mock('@/envs/app', async (original) => {
  const actual = await original<{ appEnv: object }>();
  return { ...actual, appEnv: { ...actual.appEnv, APP_URL: 'https://app.test' } };
});

type Context = Parameters<typeof createContextInner>[0];
const method = GO_API_METHODS['message.rankModels'];
const ask = async (context: Context, asked: string = method) => {
  mocks.createLambdaContext.mockImplementation(() => createContextInner(context));
  const answer = await goApiHost.authenticate(
    {
      $typeName: HostService.method.authenticate.input.typeName,
      headers: { cookie: 'a=b' },
      method: asked,
    },
    {} as never,
  );
  return answer.result;
};

describe('goApiHost.authenticate', () => {
  beforeEach(() => {
    mocks.createLambdaContext.mockReset();
  });

  it('says who sent a request', async () => {
    expect(await ask({ userId: 'user_a' })).toEqual({
      case: 'identity',
      value: { userId: 'user_a', workspaceId: '' },
    });
    const [request] = mocks.createLambdaContext.mock.calls[0] as [Request];
    expect(request.url).toBe('https://app.test/trpc/lambda/message.rankModels');
    expect(request.headers.get('cookie')).toBe('a=b');

    expect(await ask({ userId: 'user_a', workspaceId: 'ws_a' })).toMatchObject({
      value: { workspaceId: 'ws_a' },
    });
  });

  it('refuses somebody who is not signed in, and says why', async () => {
    expect(await ask({ authFailure: 'token_expired', userId: null })).toMatchObject({
      case: 'refusal',
      value: {
        code: 'unauthenticated',
        headers: { 'x-auth-failure': 'token_expired', 'x-auth-required': 'true' },
      },
    });
  });

  it('asks for the scope that the real procedure needs of an API key', async () => {
    expect(await ask({ apiKeyScopes: ['chat:read'], userId: 'user_a' })).toMatchObject({
      case: 'identity',
    });
    expect(await ask({ apiKeyScopes: ['file:read'], userId: 'user_a' })).toMatchObject({
      case: 'refusal',
      value: { code: 'permission_denied' },
    });
  });

  it('refuses a method that no procedure stands for', async () => {
    expect(await ask({ userId: 'user_a' }, 'lobehub.api.v1.StatsService/Other')).toMatchObject({
      case: 'refusal',
      value: { code: 'unimplemented' },
    });
  });

  it('does not call an outage a refusal', async () => {
    mocks.createLambdaContext.mockImplementation(async () => {
      throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR' });
    });
    await expect(
      goApiHost.authenticate({ headers: {}, method } as never, {} as never),
    ).rejects.toThrow();
  });
});

describe('GO_API_METHODS', () => {
  const procedures = (lambdaRouter as any)._def.procedures as Record<string, any>;

  it('has every method of the services in Go', () => {
    const methods = [StatsService].flatMap(({ methods, typeName }) =>
      methods.map(({ name }) => `${typeName}/${name}`),
    );
    expect(Object.values<string>(GO_API_METHODS).sort()).toEqual(methods.sort());
  });

  /**
   * Go only knows who sent the request. A middleware that decides something else, or an input that
   * the message in protobuf does not have, would be missing there.
   */
  it.each(Object.keys(GO_API_METHODS))('%s has no rule that Go would miss', (path) => {
    const { inputs, middlewares, type } = procedures[path]._def;
    const shared = (wsCompatProcedure as any)._def.middlewares.length;

    expect(type).toBe('query');
    expect(inputs).toHaveLength(0);
    // The database, its models, and the resolver.
    expect(middlewares.length - shared).toBe(3);
  });
});
