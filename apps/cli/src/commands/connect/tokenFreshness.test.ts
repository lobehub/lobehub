import { EventEmitter } from 'node:events';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ResolvedAuth } from '../../auth/resolveToken';
import {
  bindWorkspaceShareAuthLifecycle,
  createMainGatewayTokenGetter,
  createWorkspaceShareTokenController,
} from './tokenFreshness';

const { getValidTokenMock, mintWorkspaceConnectTokenMock } = vi.hoisted(() => ({
  getValidTokenMock: vi.fn(),
  mintWorkspaceConnectTokenMock: vi.fn(),
}));

vi.mock('../../auth/refresh', () => ({
  getValidToken: getValidTokenMock,
}));

vi.mock('../../device/register', () => ({
  mintWorkspaceConnectToken: mintWorkspaceConnectTokenMock,
}));

const makeJwt = (expOffsetSec: number) => {
  const exp = Math.floor(Date.now() / 1000) + expOffsetSec;
  return [
    'eyJhbGciOiJIUzI1NiJ9',
    Buffer.from(JSON.stringify({ exp, sub: 'u1' })).toString('base64url'),
    'sig',
  ].join('.');
};

describe('createMainGatewayTokenGetter', () => {
  beforeEach(() => {
    getValidTokenMock.mockReset();
    mintWorkspaceConnectTokenMock.mockReset();
  });

  it('re-mints workspace connect token directly without calling getValidToken when auth is apiKey', async () => {
    let auth: ResolvedAuth = {
      serverUrl: 'https://app.example.com',
      token: 'sk-api-key',
      tokenType: 'apiKey',
    };
    let connectToken = makeJwt(-60);
    const freshWsToken = makeJwt(3600);
    mintWorkspaceConnectTokenMock.mockResolvedValue({ token: freshWsToken });

    const getToken = createMainGatewayTokenGetter({
      getAuth: () => auth,
      getConnectToken: () => connectToken,
      setAuth: (next) => {
        auth = next;
      },
      setConnectToken: (next) => {
        connectToken = next;
      },
      workspaceId: 'ws-1',
    });

    await expect(getToken()).resolves.toBe(freshWsToken);
    expect(getValidTokenMock).not.toHaveBeenCalled();
    expect(mintWorkspaceConnectTokenMock).toHaveBeenCalledWith(auth, 'ws-1');
    expect(auth.tokenType).toBe('apiKey');
    expect(connectToken).toBe(freshWsToken);
  });

  it('re-mints workspace connect token without calling getValidToken when user JWT is still valid', async () => {
    let auth: ResolvedAuth = {
      serverUrl: 'https://app.example.com',
      token: makeJwt(3600),
      tokenType: 'jwt',
    };
    let connectToken = makeJwt(-60);
    const freshWsToken = makeJwt(1800);
    mintWorkspaceConnectTokenMock.mockResolvedValue({ token: freshWsToken });

    const getToken = createMainGatewayTokenGetter({
      getAuth: () => auth,
      getConnectToken: () => connectToken,
      setAuth: (next) => {
        auth = next;
      },
      setConnectToken: (next) => {
        connectToken = next;
      },
      workspaceId: 'ws-1',
    });

    await expect(getToken()).resolves.toBe(freshWsToken);
    expect(getValidTokenMock).not.toHaveBeenCalled();
    expect(mintWorkspaceConnectTokenMock).toHaveBeenCalledWith(auth, 'ws-1');
  });

  it('returns undefined without minting when workspace user JWT is expired and refresh fails', async () => {
    let auth: ResolvedAuth = {
      serverUrl: 'https://app.example.com',
      token: makeJwt(-60),
      tokenType: 'jwt',
    };
    let connectToken = makeJwt(-60);
    getValidTokenMock.mockResolvedValue({ detail: 'network', status: 'unavailable' });

    const getToken = createMainGatewayTokenGetter({
      getAuth: () => auth,
      getConnectToken: () => connectToken,
      setAuth: (next) => {
        auth = next;
      },
      setConnectToken: (next) => {
        connectToken = next;
      },
      workspaceId: 'ws-1',
    });

    await expect(getToken()).resolves.toBeUndefined();
    expect(getValidTokenMock).toHaveBeenCalledWith(60);
    expect(mintWorkspaceConnectTokenMock).not.toHaveBeenCalled();
  });
});

describe('bindWorkspaceShareAuthLifecycle', () => {
  beforeEach(() => {
    getValidTokenMock.mockReset();
    mintWorkspaceConnectTokenMock.mockReset();
  });

  it('does not reschedule proactive refresh or update token if client was replaced mid-remint', async () => {
    let current = true;
    let resolveMint!: (value: { token: string }) => void;
    mintWorkspaceConnectTokenMock.mockImplementation(
      () =>
        new Promise<{ token: string }>((resolve) => {
          resolveMint = resolve;
        }),
    );

    const auth: ResolvedAuth = {
      serverUrl: 'https://app.example.com',
      token: 'sk-key',
      tokenType: 'apiKey',
    };
    const tokens = createWorkspaceShareTokenController({
      getAuth: () => auth,
      initialToken: makeJwt(3600),
      setAuth: vi.fn(),
      workspaceId: 'ws-1',
    });

    let scheduledRefreshCb: (() => Promise<string | undefined>) | undefined;
    const scheduleRefresh = vi.fn((_token: string, refresh: () => Promise<string | undefined>) => {
      scheduledRefreshCb = refresh;
      return vi.fn();
    });
    const wsClient = Object.assign(new EventEmitter(), {
      reconnect: vi.fn(async () => {}),
      updateToken: vi.fn(),
    });
    const entry = { cancelRefresh: null as (() => void) | null };

    bindWorkspaceShareAuthLifecycle({
      closeConnection: vi.fn(),
      entry,
      error: vi.fn(),
      info: vi.fn(),
      isCurrentClient: () => current,
      scheduleRefresh,
      tokens,
      workspaceId: 'ws-1',
      wsClient,
    });

    expect(scheduleRefresh).toHaveBeenCalledTimes(1);
    const pendingRefresh = scheduledRefreshCb!();
    current = false;
    resolveMint({ token: makeJwt(7200) });

    await expect(pendingRefresh).resolves.toBeUndefined();
    expect(wsClient.updateToken).not.toHaveBeenCalled();
    expect(scheduleRefresh).toHaveBeenCalledTimes(1);
  });

  it('does not close a replacement client on stale auth_expired or auth_failed events', async () => {
    let current = true;
    let rejectMint!: (err: Error) => void;
    mintWorkspaceConnectTokenMock.mockImplementation(
      () =>
        new Promise<never>((_resolve, reject) => {
          rejectMint = reject;
        }),
    );

    const auth: ResolvedAuth = {
      serverUrl: 'https://app.example.com',
      token: 'sk-key',
      tokenType: 'apiKey',
    };
    const tokens = createWorkspaceShareTokenController({
      getAuth: () => auth,
      initialToken: makeJwt(3600),
      setAuth: vi.fn(),
      workspaceId: 'ws-1',
    });
    const closeConnection = vi.fn();
    const wsClient = Object.assign(new EventEmitter(), {
      reconnect: vi.fn(async () => {}),
      updateToken: vi.fn(),
    });

    bindWorkspaceShareAuthLifecycle({
      closeConnection,
      entry: { cancelRefresh: null },
      error: vi.fn(),
      info: vi.fn(),
      isCurrentClient: () => current,
      scheduleRefresh: vi.fn(() => null),
      tokens,
      workspaceId: 'ws-1',
      wsClient,
    });

    wsClient.emit('auth_expired');
    current = false;
    rejectMint(new Error('revoked'));
    await new Promise((r) => setTimeout(r, 0));

    expect(closeConnection).not.toHaveBeenCalled();

    // Also ignores auth_expired fired after already superseded
    wsClient.emit('auth_expired');
    await new Promise((r) => setTimeout(r, 0));
    expect(closeConnection).not.toHaveBeenCalled();
  });
});
