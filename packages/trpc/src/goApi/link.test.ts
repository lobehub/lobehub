import { TRPCClientError } from '@trpc/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createWorkspaceLambdaClient, lambdaClient } from '../client/lambda';

const openLogin = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({ lab: true, server: true }));
const user = { isSignedIn: false, logout: vi.fn(), openLogin: vi.fn() };

vi.mock('@/const/version', () => ({ isDesktop: false }));
vi.mock('@/services/_auth', () => ({ createHeaderWithAuth: async () => ({ 'X-Client': 'app' }) }));
vi.mock('@/business/client/trpc-headers', () => ({ getBusinessTrpcHeaders: async () => ({}) }));
vi.mock('@/services/workTypeOptIn', () => ({ workTypeOptInHeaders: () => ({}) }));
vi.mock('i18next', () => ({ t: (key: string) => key }));
vi.mock('@/store/user/store', () => ({ getUserStoreState: () => user }));
vi.mock('@/store/user/slices/preference/selectors/labPrefer', () => ({
  labPreferSelectors: { enableGoApi: () => state.lab },
}));
vi.mock('@/store/serverConfig/store', () => ({ getServerConfigStoreState: () => ({}) }));
vi.mock('@/store/serverConfig/selectors', () => ({
  serverConfigSelectors: { enableGoApi: () => state.server },
}));
vi.mock('@/components/Error/loginRequiredNotification', () => ({
  loginRequired: { redirect: openLogin },
}));

const json = (body: unknown, init?: ResponseInit) =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    ...init,
  });
const fromTRPC = (data: unknown) => json({ result: { data: { json: data } } });
const answer = vi.fn<typeof fetch>();
const pathOf = (url: unknown) => new URL(String(url), 'http://localhost').pathname;
const sent = () =>
  answer.mock.calls.map(([url, init]) => ({
    headers: new Headers(init?.headers),
    path: pathOf(url),
  }));
const failureOf = async (call: Promise<unknown>) => {
  const error = await call.then(
    () => undefined,
    (reason) => reason,
  );
  expect(error).toBeInstanceOf(TRPCClientError);
  return error as TRPCClientError<any>;
};

describe('goApiLink', () => {
  beforeEach(() => {
    state.lab = true;
    state.server = true;
    vi.stubGlobal('fetch', answer);
    vi.stubGlobal('location', new URL('http://localhost/settings/stats'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    answer.mockReset();
    openLogin.mockReset();
  });

  it('asks Go and answers in the form of tRPC', async () => {
    // int64 is a string in the JSON of Connect.
    answer.mockResolvedValueOnce(json({ models: [{ count: '12', model: 'gpt-5' }] }));
    await expect(lambdaClient.message.rankModels.query()).resolves.toEqual([
      { count: 12, id: 'gpt-5' },
    ]);

    // What is zero is not in the JSON.
    const days = [{ count: '3000000000', date: '2027-01-01', level: 4 }, { date: '2027-01-02' }];
    const expected = [
      { count: 3_000_000_000, date: '2027-01-01', level: 4 },
      { count: 0, date: '2027-01-02', level: 0 },
    ];
    answer.mockResolvedValueOnce(json({ days }));
    await expect(lambdaClient.message.getHeatmaps.query()).resolves.toEqual(expected);
    answer.mockResolvedValueOnce(json({ days }));
    await expect(lambdaClient.message.getTokenHeatmaps.query()).resolves.toEqual(expected);

    expect(sent().map(({ path }) => path)).toEqual([
      '/rpc/lobehub.api.v1.StatsService/RankModels',
      '/rpc/lobehub.api.v1.StatsService/GetMessageHeatmap',
      '/rpc/lobehub.api.v1.StatsService/GetTokenHeatmap',
    ]);
    // With the cookie of the session, which is all that says who asks.
    expect(answer.mock.calls.map(([, init]) => init?.credentials)).toEqual(
      Array.from({ length: 3 }, () => 'include'),
    );
  });

  it('keeps the workspace a client is made for', async () => {
    answer.mockResolvedValue(json({}));
    await createWorkspaceLambdaClient('ws_a').message.rankModels.query();

    expect(sent()[0].path).toContain('/rpc/');
    expect(sent()[0].headers.get('x-workspace-id')).toBe('ws_a');
  });

  it.each([
    ['the user has not chosen it', { lab: false, server: true }],
    ['the deployment has none', { lab: true, server: false }],
  ])('asks tRPC when %s', async (_, choice) => {
    Object.assign(state, choice);
    answer.mockResolvedValue(json([{ result: { data: { json: [] } } }]));
    await lambdaClient.message.rankModels.query();

    expect(sent().map(({ path }) => path)).toEqual(['/trpc/lambda/message.rankModels']);
  });

  it('leaves every other procedure to tRPC', async () => {
    answer.mockResolvedValue(fromTRPC({}));
    await lambdaClient.config.getGlobalConfig.query();

    expect(sent()[0].path).toBe('/trpc/lambda/config.getGlobalConfig');
  });

  it('shows an error of Go instead of asking tRPC', async () => {
    answer.mockResolvedValue(json({ code: 'unavailable', message: 'later' }, { status: 503 }));
    const error = await failureOf(lambdaClient.message.rankModels.query());

    expect(error.message).toBe('later');
    expect(error.data).toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      httpStatus: 503,
      path: 'message.rankModels',
    });
    expect(answer).toHaveBeenCalledTimes(1);
    expect(openLogin).not.toHaveBeenCalled();
  });

  it('asks to sign in again when Go does not know the user', async () => {
    answer.mockResolvedValue(
      json({ code: 'unauthenticated', message: 'sign in' }, { status: 401 }),
    );
    const error = await failureOf(lambdaClient.message.rankModels.query());

    expect(error.data).toMatchObject({ code: 'UNAUTHORIZED', httpStatus: 401 });
    expect(answer).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(openLogin).toHaveBeenCalled());
  });

  it('stops the request when nobody waits for it any more', async () => {
    answer.mockImplementation(
      (_, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        }),
    );
    const stop = new AbortController();
    const call = lambdaClient.message.rankModels.query(undefined, { signal: stop.signal });
    await vi.waitFor(() => expect(answer).toHaveBeenCalled());
    stop.abort();

    await expect(call).rejects.toBeDefined();
    expect(answer.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
});
