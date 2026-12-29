// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { waitForOidcService } from './ready';

const mocks = vi.hoisted(() => ({
  target: vi.fn(),
  waitForVerificationKeys: vi.fn(),
}));
vi.mock('@/libs/oidc-provider/service', () => ({ oidcServiceTarget: mocks.target }));
vi.mock('@/libs/oidc-provider/tokenKeys', () => ({
  waitForVerificationKeys: mocks.waitForVerificationKeys,
}));

const request = vi.fn();
const wait = async () => {
  const done = vi.fn();
  void waitForOidcService().then(done);
  await vi.advanceTimersByTimeAsync(0);
  return done;
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  request.mockReset();
  mocks.waitForVerificationKeys.mockResolvedValue(undefined);
  mocks.target.mockReturnValue({ baseUrl: 'https://oidc.test', tls: { fetch: request } });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('needs no service when there is none', async () => {
  mocks.target.mockReturnValue(undefined);
  expect(await wait()).toHaveBeenCalled();
});

it('waits for the keys first', async () => {
  mocks.waitForVerificationKeys.mockReturnValue(new Promise(() => {}));
  expect(await wait()).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

// The client that fetches the keys can work while the one that passes sign-ins on does not.
it.each([
  ['cannot be reached', () => Promise.reject(new TypeError('fetch failed'))],
  ['refuses this server', () => Promise.resolve(new Response(null, { status: 403 }))],
  ['is another one', () => Promise.resolve(new Response(null, { status: 404 }))],
])('waits while the service %s', async (_, answer) => {
  request.mockImplementation(answer);
  const done = await wait();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(done).not.toHaveBeenCalled();
  expect(request.mock.calls.length).toBeGreaterThan(3);
  expect(request.mock.calls.length).toBeLessThan(15);

  request.mockImplementation(() => Promise.resolve(new Response('{}')));
  await vi.advanceTimersByTimeAsync(5000);
  expect(done).toHaveBeenCalled();
});
