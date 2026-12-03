import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GatewayStreamNotifier } from '../GatewayStreamNotifier';
import type { StreamChunkData } from '../StreamEventManager';
import { createMockInner } from '../testUtils';

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const response = (status: number) =>
  Promise.resolve({ ok: status < 400, status, text: () => Promise.resolve('') });

const pushedTypes = () =>
  mockFetch.mock.calls
    .filter(([url]) => String(url).endsWith('/api/operations/push-event'))
    .map(([, init]) => JSON.parse(init.body).event.type as string);

const end = (notifier: GatewayStreamNotifier) =>
  notifier.publishAgentRuntimeEnd({
    finalState: { status: 'done' },
    operationId: 'op-1',
    reason: 'done',
    stepIndex: 1,
  });

// lobehub#24202: the run's `agent_runtime_end` is the one push nothing else
// covers for. When it is lost, a client whose socket stays open never learns
// the run ended and keeps showing "Task is running on the server".
describe('GatewayStreamNotifier terminal push', () => {
  let notifier: GatewayStreamNotifier;

  beforeEach(() => {
    mockFetch.mockReset();
    notifier = new GatewayStreamNotifier(createMockInner(), 'https://gateway.test.com', 't');
  });

  it('tries a failed terminal POST again', async () => {
    mockFetch
      .mockImplementationOnce(() => Promise.reject(new TypeError('fetch failed')))
      .mockImplementationOnce(() => response(503))
      .mockImplementation(() => response(200));

    await end(notifier);

    expect(pushedTypes()).toEqual(['agent_runtime_end', 'agent_runtime_end', 'agent_runtime_end']);
  });

  it('gives up after the retry budget', async () => {
    mockFetch.mockImplementation(() => response(502));

    await end(notifier);

    expect(pushedTypes()).toEqual(['agent_runtime_end', 'agent_runtime_end', 'agent_runtime_end']);
  });

  it('does not retry a POST the gateway refused', async () => {
    mockFetch.mockImplementation(() => response(400));

    await end(notifier);

    expect(pushedTypes()).toEqual(['agent_runtime_end']);
  });

  it('waits for a slot instead of being dropped at max inflight', async () => {
    const pending: Array<() => void> = [];
    mockFetch.mockImplementation((_url: string, init: { body: string }) => {
      if (JSON.parse(init.body).event.type === 'agent_runtime_end') return response(200);
      return new Promise((resolve) => pending.push(() => resolve(response(200))));
    });

    // Another run's chunks fill every slot of this notifier.
    for (let i = 0; i < 20; i += 1) {
      await notifier.publishStreamChunk('op-other', 0, {
        chunkType: 'text',
        content: `${i}`,
      } as StreamChunkData);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));

    const ended = end(notifier);
    await new Promise((resolve) => setTimeout(resolve, 0));
    pending.shift()!();
    await ended;
    pending.forEach((release) => release());

    expect(pushedTypes()).toContain('agent_runtime_end');
  });

  it('leaves ordinary pushes at one try', async () => {
    mockFetch.mockImplementation(() => response(503));

    await notifier.publishStreamEvent('op-1', { data: {}, stepIndex: 0, type: 'step_start' });
    await notifier.drainPushes('op-1');

    expect(pushedTypes()).toEqual(['step_start']);
  });
});
