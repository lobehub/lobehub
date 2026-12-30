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

  // Twenty terminals retrying against a stalled gateway used to keep their slots
  // through every attempt and backoff (~13s here), so a terminal queued behind
  // them timed out in `acquire` after 5s without a single POST.
  it("lets a queued terminal in between other terminals' retries", async () => {
    vi.useFakeTimers();
    try {
      mockFetch.mockImplementation((_url: string, init: { body: string }) =>
        JSON.parse(init.body).operationId === 'op-late'
          ? response(200)
          : new Promise((resolve) => setTimeout(() => resolve(response(503)), 4000)),
      );
      const stalled = Array.from({ length: 20 }, (_, i) =>
        notifier.publishAgentRuntimeEnd({
          finalState: { status: 'done' },
          operationId: `op-${i}`,
          reason: 'done',
          stepIndex: 1,
        }),
      );
      await vi.advanceTimersByTimeAsync(0);
      const late = notifier.publishAgentRuntimeEnd({
        finalState: { status: 'done' },
        operationId: 'op-late',
        reason: 'done',
        stepIndex: 1,
      });

      await vi.advanceTimersByTimeAsync(20_000);
      await Promise.all([...stalled, late]);

      const posted = mockFetch.mock.calls.map(([, init]) => JSON.parse(init.body).operationId);
      expect(posted).toContain('op-late');
    } finally {
      vi.useRealTimers();
    }
  });

  // A heterogeneous run ends through `heteroFinish`, which publishes its
  // `agent_runtime_end` as a stored event rather than through
  // `publishAgentRuntimeEnd`. It is just as much the run's last word.
  it('retries the terminal a heterogeneous run publishes as a stored event', async () => {
    mockFetch.mockImplementationOnce(() => response(503)).mockImplementation(() => response(200));

    await notifier.publishStreamEvent('op-1', {
      data: { reason: 'success' },
      stepIndex: 0,
      type: 'agent_runtime_end',
    });

    expect(pushedTypes()).toEqual(['agent_runtime_end', 'agent_runtime_end']);
  });

  it('lands a stored terminal after the chunks issued before it', async () => {
    const pending: Array<() => void> = [];
    mockFetch.mockImplementation((_url: string, init: { body: string }) => {
      if (JSON.parse(init.body).event.type === 'agent_runtime_end') return response(200);
      return new Promise((resolve) => pending.push(() => resolve(response(200))));
    });

    await notifier.publishStreamEvents!('op-1', [
      { data: { chunkType: 'text', content: 'a' }, stepIndex: 0, type: 'stream_chunk' },
    ]);
    const ended = notifier.publishStreamEvent('op-1', {
      data: { reason: 'success' },
      stepIndex: 0,
      type: 'agent_runtime_end',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pushedTypes()).toEqual(['stream_chunk']);

    pending.forEach((release) => release());
    await ended;

    expect(pushedTypes()).toEqual(['stream_chunk', 'agent_runtime_end']);
  });

  it('leaves ordinary pushes at one try', async () => {
    mockFetch.mockImplementation(() => response(503));

    await notifier.publishStreamEvent('op-1', { data: {}, stepIndex: 0, type: 'step_start' });
    await notifier.drainPushes('op-1');

    expect(pushedTypes()).toEqual(['step_start']);
  });
});

// A group member streamed over the supervisor's multiplexed socket: the browser
// only subscribes to the supervisor channel, so the mirrored copy is the terminal
// it sees. Retrying only the member channel would still lose it.
describe('GatewayStreamNotifier mirrored terminal push', () => {
  const supervisorEnds = () =>
    mockFetch.mock.calls
      .filter(([url]) => String(url).endsWith('/api/operations/push-event'))
      .map(([, init]) => JSON.parse(init.body))
      .filter((body) => body.operationId === 'op-supervisor')
      .filter((body) => body.event.type === 'agent_runtime_end');

  const failSupervisorOnce = () => {
    let failed = false;
    mockFetch.mockImplementation((url: string, init?: { body: string }) => {
      const body = init?.body ? JSON.parse(init.body) : {};
      if (
        String(url).endsWith('/api/operations/push-event') &&
        body.operationId === 'op-supervisor' &&
        body.event?.type === 'agent_runtime_end' &&
        !failed
      ) {
        failed = true;
        return response(503);
      }
      return response(200);
    });
  };

  const endMember = (notifier: GatewayStreamNotifier) =>
    notifier.publishAgentRuntimeEnd({
      finalState: { status: 'done' },
      operationId: 'op-member',
      reason: 'done',
      stepIndex: 1,
    });

  beforeEach(() => {
    mockFetch.mockReset();
  });

  it('retries the mirror registered at init', async () => {
    failSupervisorOnce();
    const notifier = new GatewayStreamNotifier(createMockInner(), 'https://gateway.test.com', 't');
    await notifier.publishAgentRuntimeInit('op-member', { mirrorToOperationId: 'op-supervisor' });

    await endMember(notifier);

    expect(supervisorEnds()).toHaveLength(2);
  });

  it('retries the mirror a queue worker resolves from metadata', async () => {
    failSupervisorOnce();
    const notifier = new GatewayStreamNotifier(
      createMockInner(),
      'https://gateway.test.com',
      't',
      async (operationId) => (operationId === 'op-member' ? 'op-supervisor' : undefined),
    );

    await endMember(notifier);

    expect(supervisorEnds()).toHaveLength(2);
  });
});
