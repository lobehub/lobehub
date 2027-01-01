import { TRPCClientError } from '@trpc/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createWorkspaceLambdaClient, lambdaClient } from '../client/lambda';

const openLogin = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({ desktop: false, lab: true, server: true }));
const user = { isSignedIn: false, logout: vi.fn(), openLogin: vi.fn(), user: { id: '' } };

vi.mock('@/const/version', () => ({
  get isDesktop() {
    return state.desktop;
  },
}));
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
const TICKET = '/trpc/lambda/goApi.getTicket';
const unauthenticated = () =>
  json({ code: 'unauthenticated', message: 'sign in' }, { status: 401 });

const fetchMock = vi.fn<typeof fetch>();
const pathOf = (url: unknown) => new URL(String(url), 'http://localhost').pathname;
const allSent = () =>
  fetchMock.mock.calls.map(([url, init]) => ({
    headers: new Headers(init?.headers),
    path: pathOf(url),
  }));
/** Without the requests for a ticket. */
const sent = () => allSent().filter(({ path }) => path !== TICKET);
const ticketsAsked = () => allSent().length - sent().length;

/** Each ticket has its number. */
const issue = vi.fn<() => Response>();
const answer = vi.fn<typeof fetch>();
const failureOf = async (call: Promise<unknown>) => {
  const error = await call.then(
    () => undefined,
    (reason) => reason,
  );
  expect(error).toBeInstanceOf(TRPCClientError);
  return error as TRPCClientError<any>;
};

let users = 0;

describe('goApiLink', () => {
  beforeEach(() => {
    state.desktop = false;
    // Somebody else, who has no ticket yet.
    user.user.id = `user_${++users}`;
    let issued = 0;
    issue.mockImplementation(() => fromTRPC({ expiresIn: 300, token: `ticket-${++issued}` }));
    fetchMock.mockImplementation(async (url, init) =>
      pathOf(url) === TICKET ? issue() : answer(url, init),
    );
    state.lab = true;
    state.server = true;
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('location', new URL('http://localhost/settings/stats'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    fetchMock.mockReset();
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
    expect(sent().map(({ headers }) => headers.get('oidc-auth'))).toEqual(
      Array.from({ length: 3 }, () => 'ticket-1'),
    );
    expect(ticketsAsked()).toBe(1);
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

    expect(allSent().map(({ path }) => path)).toEqual(['/trpc/lambda/message.rankModels']);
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

  it('shares one ticket among calls that start together', async () => {
    answer.mockImplementation(async () => json({}));
    await Promise.all([
      lambdaClient.message.rankModels.query(),
      lambdaClient.message.getHeatmaps.query(),
    ]);

    expect(sent()).toHaveLength(2);
    expect(ticketsAsked()).toBe(1);
  });

  it('asks for a new ticket before the old one expires, and for another user', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    answer.mockImplementation(async () => json({}));
    await lambdaClient.message.rankModels.query();
    vi.advanceTimersByTime(239_000);
    await lambdaClient.message.rankModels.query();
    expect(ticketsAsked()).toBe(1);
    vi.advanceTimersByTime(1000);
    await lambdaClient.message.rankModels.query();
    expect(ticketsAsked()).toBe(2);

    user.user.id = 'somebody-else';
    await lambdaClient.message.rankModels.query();
    expect(sent().map(({ headers }) => headers.get('oidc-auth'))).toEqual([
      'ticket-1',
      'ticket-1',
      'ticket-2',
      'ticket-3',
    ]);
  });

  it('tries once more with a new ticket when Go refuses the one it has', async () => {
    answer.mockResolvedValueOnce(unauthenticated()).mockResolvedValueOnce(json({}));
    await expect(lambdaClient.message.rankModels.query()).resolves.toEqual([]);

    expect(sent().map(({ headers }) => headers.get('oidc-auth'))).toEqual(['ticket-1', 'ticket-2']);
    expect(openLogin).not.toHaveBeenCalled();
  });

  it('asks to sign in again when tRPC gives out no ticket', async () => {
    issue.mockImplementation(() =>
      json(
        {
          error: {
            json: { code: -32_001, data: { code: 'UNAUTHORIZED', httpStatus: 401 }, message: '' },
          },
        },
        { status: 401 },
      ),
    );
    const error = await failureOf(lambdaClient.message.rankModels.query());

    expect(error.data).toMatchObject({ code: 'UNAUTHORIZED', httpStatus: 401 });
    expect(ticketsAsked()).toBe(1);
    expect(sent()).toHaveLength(0);
    await vi.waitFor(() => expect(openLogin).toHaveBeenCalled());

    // The next call is not stuck with the failure.
    issue.mockImplementation(() => fromTRPC({ expiresIn: 300, token: 'later' }));
    answer.mockResolvedValueOnce(json({}));
    await expect(lambdaClient.message.rankModels.query()).resolves.toEqual([]);
  });

  it('shows Go the login of the desktop app, which needs no ticket', async () => {
    state.desktop = true;
    answer.mockResolvedValueOnce(unauthenticated());
    const error = await failureOf(lambdaClient.message.rankModels.query());

    expect(error.data).toMatchObject({ code: 'UNAUTHORIZED', httpStatus: 401 });
    expect(allSent().map(({ path }) => path)).toEqual([
      '/rpc/lobehub.api.v1.StatsService/RankModels',
    ]);
    // The main process sets it.
    expect(sent()[0].headers.has('oidc-auth')).toBe(false);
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
