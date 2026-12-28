import superjson from 'superjson';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { lambdaClient as LambdaClient } from './lambda';

vi.mock('@/const/version', () => ({ isDesktop: false }));
vi.mock('@/services/_auth', () => ({ createHeaderWithAuth: async () => ({}) }));
vi.mock('@/business/client/trpc-headers', () => ({
  getBusinessTrpcHeaders: async () => ({ 'X-Workspace-Id': 'ws_1' }),
}));
vi.mock('i18next', () => ({ t: (key: string) => key }));

class FakeSocket extends EventTarget {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = 0;
  sent: any[] = [];
  constructor(readonly url: URL) {
    super();
    FakeSocket.instances.push(this);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }
  receive(frame: object) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }));
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
}

const result = (data: unknown) => JSON.stringify({ result: { data: superjson.serialize(data) } });
const json = { 'content-type': 'application/json' };

describe('lambdaClient over the tRPC socket', () => {
  const fetchMock = vi.fn();
  let enabled: boolean;
  let client: typeof LambdaClient;

  const read = (options?: { signal?: AbortSignal }) =>
    client.agent.getAgentConfigById.query({ agentId: 'agt_test' }, options);

  /** The first query goes over HTTP and starts the connection. */
  const openSocket = async () => {
    await read();
    const socket = FakeSocket.instances.at(-1)!;
    socket.open();
    fetchMock.mockClear();
    return socket;
  };
  const nextCall = async (socket: FakeSocket, count = 1) => {
    await vi.waitFor(() => expect(socket.sent.length).toBeGreaterThanOrEqual(count));
    return socket.sent[count - 1];
  };

  beforeEach(async () => {
    // Also drops the reconnect timer a test leaves behind, so it cannot connect during the next one.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    enabled = true;
    FakeSocket.instances = [];
    vi.resetModules();
    vi.stubGlobal('window', globalThis);
    vi.stubGlobal('WebSocket', FakeSocket);
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('location', new URL('https://app.test/chat'));
    vi.stubGlobal('global_serverConfigStore', {
      getState: () => ({ featureFlags: { enableTrpcWebSocket: enabled } }),
    });
    fetchMock.mockImplementation(async (input) => {
      const body = result('http');
      return new Response(String(input).includes('batch=1') ? `[${body}]` : body, {
        headers: json,
      });
    });
    ({ lambdaClient: client } = await import('./lambda'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    fetchMock.mockReset();
  });

  it('opens no socket while the flag is off', async () => {
    enabled = false;
    await expect(read()).resolves.toBe('http');
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it('does not wait for the connection, then sends queries over it', async () => {
    const socket = await openSocket();
    expect(String(socket.url)).toBe('wss://app.test/trpc/ws');

    const slow = read();
    const fast = read();
    const slowCall = await nextCall(socket);
    const fastCall = await nextCall(socket, 2);
    expect(slowCall.url).toContain('/trpc/lambda/agent.getAgentConfigById?input=');
    expect(slowCall.headers['x-workspace-id']).toBe('ws_1');

    socket.receive({
      body: result('fast'),
      contentType: json['content-type'],
      id: fastCall.id,
      status: 200,
    });
    await expect(fast).resolves.toBe('fast');
    socket.receive({
      body: result('slow'),
      contentType: json['content-type'],
      id: slowCall.id,
      status: 200,
    });
    await expect(slow).resolves.toBe('slow');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps mutations on HTTP', async () => {
    const socket = await openSocket();
    await client.message.removeMessage.mutate({ id: 'msg_1' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(socket.sent).toHaveLength(0);
  });

  it('repeats a running query over HTTP when the connection drops', async () => {
    const socket = await openSocket();
    const query = read();
    await nextCall(socket);
    socket.close();
    await expect(query).resolves.toBe('http');
  });

  it('repeats a 401 over HTTP and stops using the outdated handshake', async () => {
    const socket = await openSocket();
    const query = read();
    const { id } = await nextCall(socket);
    socket.receive({ body: '{}', contentType: json['content-type'], id, status: 401 });
    await expect(query).resolves.toBe('http');
    expect(socket.readyState).toBe(3);
  });

  it('ignores answers to the old session once the signed-in user changed', async () => {
    const socket = await openSocket();
    const query = read();
    const { id } = await nextCall(socket);
    // A real close handshake takes a round trip, and answers can still arrive during it.
    socket.close = () => {};

    const { closeSocket } = await import('./socketFetch');
    closeSocket();
    socket.receive({
      body: result('previous user'),
      contentType: json['content-type'],
      id,
      status: 200,
    });

    await expect(query).resolves.toBe('http');
  });

  it('keeps reconnecting after a connection that once worked', async () => {
    await openSocket();
    for (let i = 0; i < 5; i += 1) {
      FakeSocket.instances.at(-1)!.close();
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(FakeSocket.instances).toHaveLength(6);
  });

  it('cancels an aborted query without repeating it', async () => {
    const socket = await openSocket();
    const controller = new AbortController();
    const query = read({ signal: controller.signal });
    const { id } = await nextCall(socket);
    controller.abort();
    await expect(query).rejects.toThrow();
    expect(socket.sent[1]).toEqual({ cancel: id });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('gives up on a connection that went silent', async () => {
    const socket = await openSocket();
    const query = read();
    await nextCall(socket);
    await vi.advanceTimersByTimeAsync(46_000);
    await expect(query).resolves.toBe('http');
    expect(socket.readyState).toBe(3);
  });

  it('stops connecting after repeated refusals', async () => {
    await read();
    for (let i = 0; i < 5; i += 1) {
      FakeSocket.instances.at(-1)!.close();
      await vi.advanceTimersByTimeAsync(60_000);
    }
    await expect(read()).resolves.toBe('http');
    expect(FakeSocket.instances).toHaveLength(3);
  });
});
