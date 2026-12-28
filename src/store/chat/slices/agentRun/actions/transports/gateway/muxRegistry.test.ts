import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aiAgentService } from '@/services/aiAgent';
import { shareChatService } from '@/services/shareChat';

import { getGatewayMux, resetGatewayMuxRegistry } from './muxRegistry';

vi.mock('@/services/aiAgent', () => ({
  aiAgentService: { issueGatewayUserToken: vi.fn() },
}));

vi.mock('@/services/shareChat', () => ({
  shareChatService: { issueGatewayUserToken: vi.fn() },
}));

/** Never opens: enough for `connect()` to get past `getToken`. */
class InertWebSocket {
  static dial = vi.fn();
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  readyState = InertWebSocket.CONNECTING;
  onopen = null;
  onmessage = null;
  onclose = null;
  onerror = null;
  constructor(public url: string) {
    InertWebSocket.dial(url);
  }
  send() {}
  close() {
    this.readyState = InertWebSocket.CLOSED;
  }
}

const GATEWAY_URL = 'https://gateway.test.com';
const flushMicrotasks = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('muxRegistry', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', InertWebSocket);
    vi.mocked(aiAgentService.issueGatewayUserToken).mockResolvedValue({ token: 'owner-jwt' });
    vi.mocked(shareChatService.issueGatewayUserToken).mockResolvedValue({ token: 'share-jwt' });
  });

  afterEach(() => {
    resetGatewayMuxRegistry();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('returns one mux per gatewayUrl + identity', () => {
    const owner = getGatewayMux({ gatewayUrl: GATEWAY_URL });
    expect(getGatewayMux({ gatewayUrl: GATEWAY_URL })).toBe(owner);
    expect(getGatewayMux({ agentShareId: undefined, gatewayUrl: GATEWAY_URL })).toBe(owner);

    const share = getGatewayMux({ agentShareId: 'share-1', gatewayUrl: GATEWAY_URL });
    expect(share).not.toBe(owner);
    expect(getGatewayMux({ agentShareId: 'share-1', gatewayUrl: GATEWAY_URL })).toBe(share);
    expect(getGatewayMux({ agentShareId: 'share-2', gatewayUrl: GATEWAY_URL })).not.toBe(share);
    expect(getGatewayMux({ gatewayUrl: 'https://other.test.com' })).not.toBe(owner);
  });

  it('mints an owner user token for the owner mux', async () => {
    const owner = getGatewayMux({ gatewayUrl: GATEWAY_URL });
    void owner.connect().catch(() => {});
    await flushMicrotasks();

    expect(aiAgentService.issueGatewayUserToken).toHaveBeenCalledTimes(1);
    expect(shareChatService.issueGatewayUserToken).not.toHaveBeenCalled();
  });

  it('tells the gateway of Go that this tab runs model requests, except as a mere viewer', async () => {
    vi.mocked(aiAgentService.issueGatewayUserToken).mockResolvedValue({
      engine: 'go-v1',
      gatewayUrl: GATEWAY_URL,
      token: 'jwt',
    });
    const said = async (identity: object) => {
      void getGatewayMux({ gatewayUrl: GATEWAY_URL, ...identity })
        .connect()
        .catch(() => {});
      await flushMicrotasks();
      return new URL(InertWebSocket.dial.mock.lastCall![0]).searchParams.get('capabilities');
    };
    expect(await said({ engine: 'go-v1' })).toBe('go_llm_relay@1');
    expect(
      await said({
        engine: 'go-v1',
        observedOperationId: 'op_1798459200000_agt_a_tpc_a_go_0123456789abcdef',
      }),
    ).toBeNull();
    // The previous engine asks every tab.
    expect(await said({})).toBeNull();
  });

  it('isolates Go credentials from legacy even behind the same reverse proxy', async () => {
    const identity = { engine: 'go-v1' as const, gatewayUrl: GATEWAY_URL };
    vi.mocked(aiAgentService.issueGatewayUserToken).mockResolvedValueOnce({
      ...identity,
      token: 'go-owner-jwt',
    });
    const go = getGatewayMux(identity);
    expect(go).not.toBe(getGatewayMux({ gatewayUrl: GATEWAY_URL }));
    expect(getGatewayMux(identity)).toBe(go);
    expect(aiAgentService.issueGatewayUserToken).not.toHaveBeenCalled();

    void go.connect().catch(() => {});
    await flushMicrotasks();
    expect(aiAgentService.issueGatewayUserToken).toHaveBeenCalledWith(
      'go-v1',
      undefined,
      undefined,
    );
    expect(shareChatService.issueGatewayUserToken).not.toHaveBeenCalled();
    expect(InertWebSocket.dial).toHaveBeenCalledWith(expect.stringContaining('token=go-owner-jwt'));
  });

  it('keeps a user socket up for lifecycle notices, but not one opened to watch a run', async () => {
    class OpenWebSocket extends InertWebSocket {
      onopen: any = null;
      onmessage: any = null;
      constructor(url: string) {
        super(url);
        setTimeout(() => {
          this.readyState = InertWebSocket.OPEN;
          this.onopen?.({});
          this.onmessage?.({
            data: JSON.stringify({ connectionId: 'c', protocol: 2, type: 'ready', userId: 'u' }),
          });
        }, 0);
      }
    }
    vi.stubGlobal('WebSocket', OpenWebSocket);
    vi.mocked(aiAgentService.issueGatewayUserToken).mockResolvedValue({
      engine: 'go-v1',
      gatewayUrl: GATEWAY_URL,
      token: 'go-jwt',
    });
    const identity = { engine: 'go-v1' as const, gatewayUrl: GATEWAY_URL };
    const statuses = [];
    for (const mux of [
      getGatewayMux(identity),
      getGatewayMux({ ...identity, observedOperationId: 'op1', workspaceId: 'w' }),
    ]) {
      await mux.connect();
      const subscription = mux.subscribe('op1');
      subscription.unsubscribe();
      await flushMicrotasks();
      statuses.push(mux.status);
    }
    expect(statuses).toEqual(['connected', 'disconnected']);
  });

  it.each([undefined, 'op1'])(
    'blocks a downgraded or rerouted ticket before dialing (%s)',
    async (observedOperationId) => {
      const issue = vi.mocked(aiAgentService.issueGatewayUserToken);
      issue.mockResolvedValueOnce({ token: 'legacy-owner-jwt' });
      issue.mockResolvedValueOnce({
        engine: 'go-v1',
        gatewayUrl: 'https://other-gateway.test.com',
        token: 'go-owner-jwt',
      });
      for (const gatewayUrl of [GATEWAY_URL, 'https://stale.test.com']) {
        const mux = getGatewayMux({ engine: 'go-v1', gatewayUrl, observedOperationId });
        void mux.connect().catch(() => {});
        await flushMicrotasks();
        mux.disconnect();
      }
      expect(issue).toHaveBeenCalledTimes(2);
      expect(InertWebSocket.dial).not.toHaveBeenCalled();
    },
  );

  it('isolates operation-scoped workspace observations from each other and the owner', async () => {
    const identity = { engine: 'go-v1' as const, gatewayUrl: GATEWAY_URL, workspaceId: 'w' };
    vi.mocked(aiAgentService.issueGatewayUserToken).mockResolvedValueOnce({
      engine: 'go-v1',
      gatewayUrl: GATEWAY_URL,
      token: 'observer-jwt',
    });
    const watched = getGatewayMux({ ...identity, observedOperationId: 'op1' });
    expect(watched).not.toBe(getGatewayMux(identity));
    expect(watched).not.toBe(getGatewayMux({ ...identity, observedOperationId: 'op2' }));
    void watched.connect().catch(() => {});
    await flushMicrotasks();
    expect(aiAgentService.issueGatewayUserToken).toHaveBeenCalledWith('go-v1', 'op1', 'w');
    expect(InertWebSocket.dial).toHaveBeenCalledWith(expect.stringContaining('token=observer-jwt'));
  });

  it('isolates visitor tickets by share and operation on the Go gateway', async () => {
    const identity = { agentShareId: 'share-1', engine: 'go-v1' as const, gatewayUrl: GATEWAY_URL };
    const mux = getGatewayMux({ ...identity, observedOperationId: 'op-1' });
    expect(mux).not.toBe(getGatewayMux({ ...identity, observedOperationId: 'op-2' }));
    expect(mux).not.toBe(
      getGatewayMux({ ...identity, agentShareId: undefined, observedOperationId: 'op-1' }),
    );
    vi.mocked(shareChatService.issueGatewayUserToken).mockResolvedValueOnce({
      gatewayUrl: GATEWAY_URL,
      token: 'visitor',
    });
    void mux.connect().catch(() => {});
    await flushMicrotasks();
    expect(shareChatService.issueGatewayUserToken).toHaveBeenCalledWith('share-1', 'op-1');
    expect(aiAgentService.issueGatewayUserToken).not.toHaveBeenCalled();
  });

  it.each([
    { token: 'legacy-share' },
    { gatewayUrl: 'https://other.example.com', token: 'stale-share' },
  ])('does not forward unscoped or redirected visitor credentials ($token)', async (ticket) => {
    vi.mocked(shareChatService.issueGatewayUserToken).mockResolvedValueOnce(ticket);
    const mux = getGatewayMux({
      agentShareId: 'share-1',
      engine: 'go-v1',
      gatewayUrl: GATEWAY_URL,
      observedOperationId: 'op-1',
    });
    void mux.connect().catch(() => {});
    await flushMicrotasks();
    expect(shareChatService.issueGatewayUserToken).toHaveBeenCalledWith('share-1', 'op-1');
    expect(aiAgentService.issueGatewayUserToken).not.toHaveBeenCalled();
    expect(InertWebSocket.dial).not.toHaveBeenCalled();
  });

  it('mints a share-scoped token for a share visitor mux', async () => {
    const share = getGatewayMux({ agentShareId: 'share-1', gatewayUrl: GATEWAY_URL });
    void share.connect().catch(() => {});
    await flushMicrotasks();

    expect(shareChatService.issueGatewayUserToken).toHaveBeenCalledWith('share-1');
    expect(aiAgentService.issueGatewayUserToken).not.toHaveBeenCalled();
  });

  it('reset disconnects every mux and forgets it', () => {
    const owner = getGatewayMux({ gatewayUrl: GATEWAY_URL });
    const disconnect = vi.spyOn(owner, 'disconnect');

    resetGatewayMuxRegistry();

    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(getGatewayMux({ gatewayUrl: GATEWAY_URL })).not.toBe(owner);
  });
});
