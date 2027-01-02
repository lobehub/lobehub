// @vitest-environment node
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { requestScope } from '@/server/utils/requestScope';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import task from '../../task';
import verify from '../../verify';

const launch = vi.hoisted(() => vi.fn());
/** Starts a run, and then goes on until the run was launched or that is clear to come later. */
const goesOn = vi.hoisted(() => async (c: { json: (body: object) => Response }) => {
  afterUnscoped(launch, { startEarly: true });
  await new Promise((resolve) => setTimeout(resolve, 20));
  return c.json({ launched: launch.mock.calls.length });
});
vi.mock('../qstashAuth', () => ({
  qstashAuth: () => (_: unknown, next: () => Promise<void>) => next(),
}));
vi.mock('../../task/handlers/heartbeatTick', () => ({ heartbeatTick: goesOn }));
vi.mock('../../task/handlers/onCreatorComplete', () => ({ onCreatorComplete: goesOn }));
vi.mock('../../task/handlers/onTopicComplete', () => ({ onTopicComplete: goesOn }));
vi.mock('../../task/handlers/scheduleDispatch', () => ({ scheduleDispatch: goesOn }));
vi.mock('../../task/handlers/scheduledTopicDispatch', () => ({ scheduledTopicDispatch: goesOn }));
vi.mock('../../task/handlers/scheduleExecute', () => ({ scheduleExecute: goesOn }));
vi.mock('../../task/handlers/watchdog', () => ({ watchdog: goesOn }));
vi.mock('../../verify/handlers/onEvidenceComplete', () => ({ onEvidenceComplete: goesOn }));
vi.mock('../../verify/handlers/onOperationComplete', () => ({ onOperationComplete: goesOn }));
vi.mock('../../verify/handlers/onVerifierComplete', () => ({ onVerifierComplete: goesOn }));
vi.mock('../../verify/handlers/sweep', () => ({ sweep: goesOn }));

const app = new Hono().use('*', requestScope()).route('/task', task).route('/verify', verify);
const launchedDuring = async (path: string) => {
  const response = await app.request(path, { method: 'POST' });
  return ((await response.json()) as { launched: number }).launched;
};

describe('a run that a queued request starts', () => {
  beforeEach(() => void launch.mockReset());

  it.each([
    '/task/on-topic-complete',
    '/task/scheduled-topic-dispatch',
    '/task/watchdog',
    '/verify/sweep',
  ])('begins while the request goes on: %s', async (path) => {
    expect(await launchedDuring(path)).toBe(1);
  });

  it.each(['/task/heartbeat-tick', '/task/schedule-execute'])(
    'begins after the response of one that starts a single run: %s',
    async (path) => {
      expect(await launchedDuring(path)).toBe(0);
      await vi.waitFor(() => expect(launch).toHaveBeenCalledOnce());
    },
  );
});
