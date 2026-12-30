import { describe, expect, it, vi } from 'vitest';

import type { CodexAppServerClient } from './CodexAppServerClient';
import { CodexAppServerConnectionError } from './CodexAppServerClient';
import { CodexThreadSession } from './CodexThreadSession';

const THREAD = 'thread-1';
const TURN = 'turn-1';

const completedTurn = {
  completedAt: 2,
  durationMs: null,
  error: null,
  id: TURN,
  items: [],
  itemsView: 'full',
  startedAt: 1,
  status: 'completed',
};

/** A shared app-server stand-in; the test completes each turn itself. */
const createHarness = () => {
  let disconnect = () => {};
  let notify: (method: string, params: unknown) => Promise<void> = async () => {};
  const requests: Array<{ method: string; params: unknown }> = [];
  const statuses: string[] = [];

  const client = {
    acquireConsumer: vi.fn(() => vi.fn()),
    acquireThread: vi.fn(() => vi.fn()),
    connect: vi.fn().mockResolvedValue({ userAgent: 'codex-test' }),
    onDisconnect: vi.fn((handler: () => void) => {
      disconnect = handler;
      return vi.fn();
    }),
    onRawMessage: vi.fn(() => vi.fn()),
    registerThread: vi.fn(() => vi.fn()),
    request: vi.fn(async (method: string, params: unknown): Promise<unknown> => {
      requests.push({ method, params });
      if (method === 'thread/start') return { model: 'gpt-5.5-codex', thread: { id: THREAD } };
      if (method === 'turn/start') return { turn: { ...completedTurn, status: 'inProgress' } };
      return {};
    }),
    subscribe: vi.fn((_threadId: string, handler: typeof notify) => {
      notify = handler;
      return vi.fn();
    }),
    subscribeServerRequests: vi.fn(() => vi.fn()),
  };

  const createSession = (initialThreadId?: string) =>
    new CodexThreadSession({
      // The stand-in implements only the client surface a session touches.
      client: client as unknown as CodexAppServerClient,
      initialThreadId,
      onEvents: () => {},
      onRuntimeStatus: ({ state }) => statuses.push(state),
      onSessionId: () => {},
      sessionId: 'session-1',
      threadParams: { approvalPolicy: 'never', cwd: '/workspace', sandbox: 'danger-full-access' },
    });

  /** Runs one turn to completion on a freshly started thread. */
  const runTurn = async (session: CodexThreadSession) => {
    const running = session.run({
      input: [{ text: 'hello', text_elements: [], type: 'text' }],
      onRawMessage: () => {},
      operationId: 'op-a',
    });
    await vi.waitFor(() => expect(statuses.at(-1)).toBe('running'));
    await notify('turn/completed', { threadId: THREAD, turn: completedTurn });
    await running;
  };

  const unsubscribes = () => requests.filter(({ method }) => method === 'thread/unsubscribe');

  return { client, createSession, disconnect: () => disconnect(), requests, runTurn, unsubscribes };
};

describe('CodexThreadSession close', () => {
  // ROOT CAUSE:
  // Desktop shares one long-lived `codex app-server`. Dropping local callbacks on close left
  // the server subscribed to the thread, so it kept the thread's writer lock and other
  // clients failed with `thread ... already has an active writer` (#24104).
  it('unsubscribes the server from its thread so the writer lock is released', async () => {
    const harness = createHarness();
    const session = harness.createSession();

    await harness.runTurn(session);
    expect(harness.unsubscribes()).toEqual([]);

    session.close();
    session.close();

    expect(harness.unsubscribes()).toEqual([
      { method: 'thread/unsubscribe', params: { threadId: THREAD } },
    ]);
  });

  it('sends no unsubscribe when no thread was attached', () => {
    const fresh = createHarness();
    fresh.createSession().close();

    const resumable = createHarness();
    resumable.createSession('thread-existing').close();

    expect(fresh.requests).toEqual([]);
    expect(resumable.requests).toEqual([]);
  });

  it('swallows a failed unsubscribe because a closed connection releases the thread anyway', async () => {
    const harness = createHarness();
    const session = harness.createSession();
    await harness.runTurn(session);
    const failure = new CodexAppServerConnectionError('Codex app-server stdin is unavailable');
    harness.client.request.mockRejectedValueOnce(failure);
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      expect(() => session.close()).not.toThrow();
      expect(harness.client.request).toHaveBeenLastCalledWith('thread/unsubscribe', {
        threadId: THREAD,
      });
      await vi.waitFor(() =>
        expect(consoleError).toHaveBeenCalledWith(expect.any(String), failure),
      );
    } finally {
      consoleError.mockRestore();
    }
  });

  it('does not reconnect to unsubscribe a thread the lost app-server already dropped', async () => {
    const harness = createHarness();
    const session = harness.createSession();
    await harness.runTurn(session);

    harness.disconnect();
    session.close();

    expect(harness.unsubscribes()).toEqual([]);
  });
});
