// @vitest-environment node
import { Code, ConnectError } from '@connectrpc/connect';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useGoDeployment } from '@/server/modules/GoAgentRuntime/deployment.testHelper';

import { isGoReachable, wasHeard } from './reach';

const getView = vi.hoisted(() => vi.fn());
vi.mock('./client', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  turnClient: () => ({ getView }),
}));

const fails = (code: Code) => new ConnectError('no', code);
/** Lets every pause pass without waiting for it. */
const soon = async <T>(work: Promise<T>) => {
  const result = work.then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  await vi.runAllTimersAsync();
  return result;
};

useGoDeployment();
beforeEach(() => {
  vi.useFakeTimers();
  getView.mockReset();
});
afterEach(() => vi.useRealTimers());

it.each([
  ['an answer', [undefined], true],
  ['no record of the turn', [Code.NotFound], true],
  ['a refusal', [Code.Internal], true],
  ['one lost call', [Code.Unavailable, undefined], true],
  ['silence', [Code.Unavailable, Code.DeadlineExceeded], false],
])('takes %s for %j', async (_name, codes, isReachable) => {
  for (const code of codes)
    if (code === undefined) getView.mockResolvedValueOnce({});
    else getView.mockRejectedValueOnce(fails(code));
  expect(await soon(isGoReachable('turn'))).toEqual({ value: isReachable });
  expect(getView).toHaveBeenCalledTimes(codes.length);
});

it('asks nobody on a server without the engine', async () => {
  vi.unstubAllEnvs();
  expect(await soon(isGoReachable('turn'))).toEqual({ value: false });
  expect(getView).not.toHaveBeenCalled();
});

it('asks no further once the turn took it', async () => {
  expect(await soon(wasHeard('turn', async () => {}))).toEqual({ value: true });
  expect(getView).not.toHaveBeenCalled();
});

it('throws a refusal, which is an answer of the engine', async () => {
  const refusal = fails(Code.PermissionDenied);
  expect(await soon(wasHeard('turn', () => Promise.reject(refusal)))).toEqual({ error: refusal });
});

it.each([
  ['fails', () => Promise.reject(fails(Code.Unavailable))],
  ['hangs', () => new Promise(() => {})],
])('gives a turn up when the call %s and the engine is silent', async (_name, tell) => {
  getView.mockRejectedValue(fails(Code.Unavailable));
  expect(await soon(wasHeard('turn', tell))).toEqual({ value: false });
});

it('does not give a turn up while the engine answers', async () => {
  getView.mockResolvedValue({});
  const lost = fails(Code.Unavailable);
  expect(await soon(wasHeard('turn', () => Promise.reject(lost)))).toEqual({ error: lost });
  const slow = () => new Promise((resolve) => void setTimeout(resolve, 20_000));
  expect(await soon(wasHeard('turn', slow))).toEqual({ value: true });
});
