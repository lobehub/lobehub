import { randomUUID } from 'node:crypto';

import type * as LobechatConstModule from '@lobechat/const';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { cacheScope, createReplicaState } from '@/libs/replica';
import { toolsClient } from '@/libs/trpc/client';
import { useUserStore } from '@/store/user';

import { useToolStore } from '../../store';
import { initialLobehubSkillStoreState } from './initialState';
import { LobehubSkillStatus } from './types';

// Each test owns a fresh replica scope, so the store's replica entries and the
// connections list's local intent never leak from one case to the next.
let scope = '';
vi.spyOn(cacheScope, 'get').mockImplementation(() => scope);
vi.spyOn(cacheScope, 'use').mockImplementation(() => scope);

beforeEach(() => {
  vi.clearAllMocks();
  scope = `lobehub-skill-action-${randomUUID()}:personal`;
  useUserStore.setState({ isSignedIn: false });
  act(() => useToolStore.setState(initialLobehubSkillStoreState));
});

vi.mock('@lobechat/const', async (importOriginal) => {
  const actual = await importOriginal<typeof LobechatConstModule>();
  return {
    ...actual,
    getLobehubSkillProviderById: vi.fn((id: string) => ({
      id,
      label: id.charAt(0).toUpperCase() + id.slice(1),
      icon: '🔗',
    })),
  };
});

vi.mock('@/libs/trpc/client', () => ({
  toolsClient: {
    market: {
      connectAuthorizeAccount: { mutate: vi.fn() },
      connectCallTool: { mutate: vi.fn() },
      connectGetAuthorizeUrl: { query: vi.fn() },
      connectGetStatus: { query: vi.fn() },
      connectListConnections: { query: vi.fn() },
      connectListTools: { query: vi.fn() },
      connectRefresh: { mutate: vi.fn() },
      connectRevoke: { mutate: vi.fn() },
      connectRevokeAccount: { mutate: vi.fn() },
    },
  },
}));

const createSkillServerState = (
  lobehubSkillServers: typeof initialLobehubSkillStoreState.lobehubSkillServers = [],
) => ({
  lobehubSkillServers,
  lobehubSkillLoadingIds: new Set<string>(),
  lobehubSkillExecutingToolIds: new Set<string>(),
});

const createConnectedLinearServer = () => ({
  identifier: 'linear',
  name: 'Linear',
  isConnected: true,
  status: LobehubSkillStatus.CONNECTED,
});

const createSWRWrapper = () => {
  const value = { dedupingInterval: 0, provider: () => new Map() };

  return function SWRTestWrapper({ children }: { children: ReactNode }) {
    return createElement(SWRConfig, { value }, children);
  };
};

describe('lobehubSkillStore actions', () => {
  describe('accounts of a provider', () => {
    const account = (id: string, lastAuthorizationId?: string) => ({
      id,
      lastAuthorizationId,
      name: id,
    });
    const listed = (...accounts: ReturnType<typeof account>[]) =>
      vi.mocked(toolsClient.market.connectListConnections.query).mockResolvedValue({
        connections: accounts.length ? [{ accounts, providerId: 'linear' }] : [],
      } as any);
    const connected = (...accounts: ReturnType<typeof account>[]) => {
      const tools = [{ inputSchema: { type: 'object' }, name: 'run' }];
      act(() => {
        useToolStore.setState({
          ...initialLobehubSkillStoreState,
          ...createSkillServerState([{ ...createConnectedLinearServer(), accounts, tools }]),
        });
      });
    };
    const server = () => useToolStore.getState().lobehubSkillServers?.[0];
    const popup = () =>
      ({ close: vi.fn(), closed: false, location: { href: '' } }) as unknown as Window;
    const signIn = async (accountId?: string) => {
      vi.useFakeTimers();
      try {
        const flow = useToolStore
          .getState()
          .connectLobehubSkillAccount('linear', { accountId, popup: popup() });
        await vi.advanceTimersByTimeAsync(2000);
        return await flow;
      } finally {
        vi.useRealTimers();
      }
    };

    beforeEach(() => {
      vi.mocked(toolsClient.market.connectAuthorizeAccount.mutate).mockResolvedValue({
        authorizationId: 'auth',
        authorizeUrl: 'https://market',
      });
    });

    it('adds an account and keeps the tools', async () => {
      connected(account('a'));
      listed(account('a'), account('b', 'auth'));
      expect(await signIn()).toEqual({ linkId: 'b', outcome: 'created' });
      expect(server()?.accounts).toHaveLength(2);
      expect(server()?.tools).toHaveLength(1);
    });

    it('tells an account that was connected already', async () => {
      connected(account('a', 'old'), account('b'));
      listed(account('a', 'auth'), account('b'));
      expect(await signIn()).toEqual({ linkId: 'a', outcome: 'matchedExisting' });
      expect(await signIn('b')).toEqual({ linkId: 'a', outcome: 'matchedExisting' });
      expect(await signIn('a')).toEqual({ linkId: 'a', outcome: 'reauthorized' });
    });

    it('stops when the space changes meanwhile', async () => {
      connected(account('a'));
      listed(account('b', 'auth'));
      vi.useFakeTimers();
      try {
        const flow = useToolStore
          .getState()
          .connectLobehubSkillAccount('linear', { popup: popup() })
          .catch((error) => error);
        await vi.advanceTimersByTimeAsync(0);
        scope = 'another-space';
        await vi.advanceTimersByTimeAsync(2000);
        expect((await flow).reason).toBe('dismissed');
      } finally {
        vi.useRealTimers();
      }
      expect(toolsClient.market.connectListConnections.query).not.toHaveBeenCalled();
    });

    it('removes one account, and the provider with the last one', async () => {
      connected(account('a'), account('b'));
      listed(account('b'));
      await act(() => useToolStore.getState().removeLobehubSkillAccount('linear', 'a'));
      expect(toolsClient.market.connectRevokeAccount.mutate).toHaveBeenCalledWith({
        accountId: 'a',
        provider: 'linear',
      });
      expect(server()?.accounts?.map((item) => item.id)).toEqual(['b']);

      // Another tab connected one more meanwhile
      listed(account('c'));
      await act(() => useToolStore.getState().removeLobehubSkillAccount('linear', 'b'));
      expect(server()?.accounts?.map((item) => item.id)).toEqual(['c']);

      listed();
      await act(() => useToolStore.getState().removeLobehubSkillAccount('linear', 'c'));
      expect(server()).toBeUndefined();
      expect(toolsClient.market.connectRevoke.mutate).not.toHaveBeenCalled();
    });
  });

  describe('callLobehubSkillTool', () => {
    it('should call tool successfully and return result', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      const mockResponse = {
        data: { result: 'success' },
      };
      vi.mocked(toolsClient.market.connectCallTool.mutate).mockResolvedValue(mockResponse as any);

      let callResult;
      await act(async () => {
        callResult = await result.current.callLobehubSkillTool({
          provider: 'linear',
          toolName: 'createIssue',
          args: { title: 'Test Issue' },
        });
      });

      expect(callResult).toEqual({ data: mockResponse.data, success: true });
      expect(toolsClient.market.connectCallTool.mutate).toHaveBeenCalledWith({
        provider: 'linear',
        toolName: 'createIssue',
        args: { title: 'Test Issue' },
        topicId: undefined,
      });
    });

    it('should return failure when the tool response is unsuccessful', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      vi.mocked(toolsClient.market.connectCallTool.mutate).mockResolvedValue({
        data: null,
        error: { code: 'POSTHOG_QUERY_FAILED', message: 'Query failed' },
        success: false,
      } as any);

      let callResult;
      await act(async () => {
        callResult = await result.current.callLobehubSkillTool({
          args: { query: 'select * from events' },
          provider: 'posthog',
          toolName: 'query',
        });
      });

      expect(callResult).toEqual({
        data: null,
        error: 'Query failed',
        errorCode: 'POSTHOG_QUERY_FAILED',
        success: false,
      });
      expect(result.current.lobehubSkillExecutingToolIds.has('posthog:query')).toBe(false);
    });

    it('should use string response data as the failure message when no structured error is provided', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      vi.mocked(toolsClient.market.connectCallTool.mutate).mockResolvedValue({
        data: 'PostHog query timed out',
        success: false,
      } as any);

      let callResult;
      await act(async () => {
        callResult = await result.current.callLobehubSkillTool({
          args: { query: 'select * from events' },
          provider: 'posthog',
          toolName: 'query',
        });
      });

      expect(callResult).toEqual({
        data: 'PostHog query timed out',
        error: 'PostHog query timed out',
        errorCode: undefined,
        success: false,
      });
      expect(result.current.lobehubSkillExecutingToolIds.has('posthog:query')).toBe(false);
    });

    it('should stringify response data objects as the failure message', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      vi.mocked(toolsClient.market.connectCallTool.mutate).mockResolvedValue({
        data: { detail: 'PostHog query timed out', status: 504 },
        success: false,
      } as any);

      let callResult;
      await act(async () => {
        callResult = await result.current.callLobehubSkillTool({
          args: { query: 'select * from events' },
          provider: 'posthog',
          toolName: 'query',
        });
      });

      expect(callResult).toEqual({
        data: { detail: 'PostHog query timed out', status: 504 },
        error: JSON.stringify({ detail: 'PostHog query timed out', status: 504 }),
        errorCode: undefined,
        success: false,
      });
    });

    it('should use a generic failure message when an unsuccessful response has no detail', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      vi.mocked(toolsClient.market.connectCallTool.mutate).mockResolvedValue({
        data: null,
        success: false,
      } as any);

      let callResult;
      await act(async () => {
        callResult = await result.current.callLobehubSkillTool({
          args: {},
          provider: 'posthog',
          toolName: 'query',
        });
      });

      expect(callResult).toEqual({
        data: null,
        error: 'LobeHub Skill call failed',
        errorCode: undefined,
        success: false,
      });
    });

    it('should track executing state during tool call', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      let resolvePromise: (value: any) => void;
      const promise = new Promise((resolve) => {
        resolvePromise = resolve;
      });
      vi.mocked(toolsClient.market.connectCallTool.mutate).mockReturnValue(promise as any);

      const callPromise = act(async () => {
        return result.current.callLobehubSkillTool({
          provider: 'linear',
          toolName: 'createIssue',
        });
      });

      // Tool should be marked as executing during the call
      await waitFor(() => {
        expect(result.current.lobehubSkillExecutingToolIds.has('linear:createIssue')).toBe(true);
      });

      // Resolve the promise
      resolvePromise!({ data: {} });
      await callPromise;

      // Tool should no longer be executing after completion
      expect(result.current.lobehubSkillExecutingToolIds.has('linear:createIssue')).toBe(false);
    });

    // The server reports a missing / expired connection as PRECONDITION_FAILED with
    // the code in errorData (the message is human text).
    it.each(['NOT_CONNECTED', 'TOKEN_EXPIRED'])(
      'should flag a PRECONDITION_FAILED %s error as needing authorization',
      async (code) => {
        const { result } = renderHook(() => useToolStore());

        vi.mocked(toolsClient.market.connectCallTool.mutate).mockRejectedValue(
          Object.assign(new Error('Provider not connected. Please authorize first.'), {
            data: { code: 'PRECONDITION_FAILED', errorData: { code } },
          }),
        );

        let callResult;
        await act(async () => {
          callResult = await result.current.callLobehubSkillTool({
            provider: 'linear',
            toolName: 'createIssue',
          });
        });

        expect(callResult).toEqual({
          error: 'Provider not connected. Please authorize first.',
          errorCode: 'NOT_CONNECTED',
          success: false,
        });
        expect(result.current.lobehubSkillExecutingToolIds.has('linear:createIssue')).toBe(false);
      },
    );

    it('should not treat a generic UNAUTHORIZED or code-in-message error as NOT_CONNECTED', async () => {
      const { result } = renderHook(() => useToolStore());

      for (const error of [
        Object.assign(new Error('Unauthorized'), { data: { code: 'UNAUTHORIZED' } }),
        new Error('NOT_CONNECTED'),
      ]) {
        vi.mocked(toolsClient.market.connectCallTool.mutate).mockRejectedValueOnce(error);

        let callResult;
        await act(async () => {
          callResult = await result.current.callLobehubSkillTool({
            provider: 'linear',
            toolName: 'createIssue',
          });
        });

        expect(callResult).toEqual({ error: error.message, success: false });
      }
    });

    it('should handle generic error', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      vi.mocked(toolsClient.market.connectCallTool.mutate).mockRejectedValue(
        new Error('Network error'),
      );

      let callResult;
      await act(async () => {
        callResult = await result.current.callLobehubSkillTool({
          provider: 'linear',
          toolName: 'createIssue',
        });
      });

      expect(callResult).toEqual({
        error: 'Network error',
        success: false,
      });
    });
  });

  describe('checkLobehubSkillStatus', () => {
    it('should check status and add server when connected', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      const mockResponse = {
        connected: true,
        icon: 'linear-icon',
        connection: {
          providerUsername: 'testuser',
          scopes: ['read', 'write'],
          tokenExpiresAt: '2024-12-31T00:00:00Z',
        },
      };
      vi.mocked(toolsClient.market.connectGetStatus.query).mockResolvedValue(mockResponse as any);
      vi.mocked(toolsClient.market.connectListTools.query).mockResolvedValue({
        provider: 'linear',
        tools: [],
      });

      let server;
      await act(async () => {
        server = await result.current.checkLobehubSkillStatus('linear');
      });

      expect(server).toMatchObject({
        identifier: 'linear',
        name: 'Linear',
        isConnected: true,
        status: LobehubSkillStatus.CONNECTED,
        providerUsername: 'testuser',
        scopes: ['read', 'write'],
      });
      expect(result.current.lobehubSkillServers).toHaveLength(1);
      expect(result.current.lobehubSkillLoadingIds.has('linear')).toBe(false);
    });

    it('should keep whose personal authorization a workspace uses', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      vi.mocked(toolsClient.market.connectGetStatus.query).mockResolvedValue({
        connected: true,
        connection: {
          providerUsername: 'owner-gh',
          reference: { sourceAccountId: 7, sourceDisplayName: 'Owner', sourceUserId: 'user_owner' },
          scopes: ['repo'],
        },
      } as any);
      vi.mocked(toolsClient.market.connectListTools.query).mockResolvedValue({
        provider: 'github',
        tools: [],
      });

      let server;
      await act(async () => {
        server = await result.current.checkLobehubSkillStatus('github');
      });

      expect(server).toMatchObject({
        isConnected: true,
        reference: { sourceDisplayName: 'Owner', sourceUserId: 'user_owner' },
      });
      expect((server as any).referencedByWorkspaceIds).toBeUndefined();
    });

    it('should check status and add server when not connected', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      const mockResponse = {
        connected: false,
        icon: 'linear-icon',
      };
      vi.mocked(toolsClient.market.connectGetStatus.query).mockResolvedValue(mockResponse as any);

      let server;
      await act(async () => {
        server = await result.current.checkLobehubSkillStatus('linear');
      });

      expect(server).toMatchObject({
        identifier: 'linear',
        isConnected: false,
        status: LobehubSkillStatus.NOT_CONNECTED,
      });
      expect(toolsClient.market.connectListTools.query).not.toHaveBeenCalled();
    });

    it('should update existing server instead of adding new one', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(
          createSkillServerState([
            {
              identifier: 'linear',
              name: 'Linear',
              isConnected: false,
              status: LobehubSkillStatus.NOT_CONNECTED,
            },
          ]),
        );
      });

      const mockResponse = {
        connected: true,
        icon: 'linear-icon',
        connection: {
          providerUsername: 'testuser',
          scopes: ['read'],
          tokenExpiresAt: '2024-12-31T00:00:00Z',
        },
      };
      vi.mocked(toolsClient.market.connectGetStatus.query).mockResolvedValue(mockResponse as any);
      vi.mocked(toolsClient.market.connectListTools.query).mockResolvedValue({
        provider: 'linear',
        tools: [],
      });

      await act(async () => {
        await result.current.checkLobehubSkillStatus('linear');
      });

      expect(result.current.lobehubSkillServers).toHaveLength(1);
      expect((result.current.lobehubSkillServers ?? [])[0].isConnected).toBe(true);
      expect((result.current.lobehubSkillServers ?? [])[0].status).toBe(
        LobehubSkillStatus.CONNECTED,
      );
    });

    it('should track loading state during status check', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      let resolvePromise: (value: any) => void;
      const promise = new Promise((resolve) => {
        resolvePromise = resolve;
      });
      vi.mocked(toolsClient.market.connectGetStatus.query).mockReturnValue(promise as any);

      const checkPromise = act(async () => {
        return result.current.checkLobehubSkillStatus('linear');
      });

      // Should be loading during the check
      await waitFor(() => {
        expect(result.current.lobehubSkillLoadingIds.has('linear')).toBe(true);
      });

      // Resolve the promise
      resolvePromise!({ connected: false, icon: '' });
      await checkPromise;

      // Should not be loading after completion
      expect(result.current.lobehubSkillLoadingIds.has('linear')).toBe(false);
    });

    it('should handle error and return undefined', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      vi.mocked(toolsClient.market.connectGetStatus.query).mockRejectedValue(
        new Error('Network error'),
      );

      let server;
      await act(async () => {
        server = await result.current.checkLobehubSkillStatus('linear');
      });

      expect(server).toBeUndefined();
      expect(result.current.lobehubSkillLoadingIds.has('linear')).toBe(false);
    });
  });

  describe('getLobehubSkillAuthorizeUrl', () => {
    it('should return authorization URL and code', async () => {
      const { result } = renderHook(() => useToolStore());

      const mockResponse = {
        authorizeUrl: 'https://auth.linear.app/authorize?code=abc123',
        code: 'abc123',
        expiresIn: 600,
      };
      vi.mocked(toolsClient.market.connectGetAuthorizeUrl.query).mockResolvedValue(
        mockResponse as any,
      );

      let authInfo;
      await act(async () => {
        authInfo = await result.current.getLobehubSkillAuthorizeUrl('linear');
      });

      expect(authInfo).toEqual({
        authorizeUrl: 'https://auth.linear.app/authorize?code=abc123',
        code: 'abc123',
        expiresIn: 600,
      });
      expect(toolsClient.market.connectGetAuthorizeUrl.query).toHaveBeenCalledWith({
        provider: 'linear',
        redirectUri: undefined,
        scopes: undefined,
      });
    });

    it('should pass options to query', async () => {
      const { result } = renderHook(() => useToolStore());

      const mockResponse = {
        authorizeUrl: 'https://auth.linear.app/authorize',
        code: 'xyz789',
        expiresIn: 300,
      };
      vi.mocked(toolsClient.market.connectGetAuthorizeUrl.query).mockResolvedValue(
        mockResponse as any,
      );

      await act(async () => {
        await result.current.getLobehubSkillAuthorizeUrl('linear', {
          scopes: ['read', 'write'],
          redirectUri: 'https://example.com/callback',
        });
      });

      expect(toolsClient.market.connectGetAuthorizeUrl.query).toHaveBeenCalledWith({
        provider: 'linear',
        scopes: ['read', 'write'],
        redirectUri: 'https://example.com/callback',
      });
    });
  });

  describe('internal_updateLobehubSkillServer', () => {
    it('should update existing server', () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState([createConnectedLinearServer()]));
      });

      act(() => {
        result.current.internal_updateLobehubSkillServer('linear', {
          status: LobehubSkillStatus.ERROR,
          errorMessage: 'Token expired',
        });
      });

      expect((result.current.lobehubSkillServers ?? [])[0]).toMatchObject({
        identifier: 'linear',
        status: LobehubSkillStatus.ERROR,
        errorMessage: 'Token expired',
      });
    });

    it('should do nothing when server not found', () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      act(() => {
        result.current.internal_updateLobehubSkillServer('non-existent', {
          status: LobehubSkillStatus.ERROR,
        });
      });

      expect(result.current.lobehubSkillServers).toHaveLength(0);
    });
  });

  describe('refreshLobehubSkillToken', () => {
    it('should refresh token successfully and update server', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(
          createSkillServerState([
            {
              identifier: 'linear',
              name: 'Linear',
              isConnected: true,
              status: LobehubSkillStatus.CONNECTED,
              tokenExpiresAt: '2024-01-01T00:00:00Z',
            },
          ]),
        );
      });

      const mockResponse = {
        refreshed: true,
        connection: {
          tokenExpiresAt: '2024-12-31T00:00:00Z',
        },
      };
      vi.mocked(toolsClient.market.connectRefresh.mutate).mockResolvedValue(mockResponse as any);

      let refreshed;
      await act(async () => {
        refreshed = await result.current.refreshLobehubSkillToken('linear');
      });

      expect(refreshed).toBe(true);
      expect((result.current.lobehubSkillServers ?? [])[0].tokenExpiresAt).toBe(
        '2024-12-31T00:00:00Z',
      );
      expect((result.current.lobehubSkillServers ?? [])[0].status).toBe(
        LobehubSkillStatus.CONNECTED,
      );
    });

    it('should return false when refresh fails', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState([createConnectedLinearServer()]));
      });

      const mockResponse = {
        refreshed: false,
      };
      vi.mocked(toolsClient.market.connectRefresh.mutate).mockResolvedValue(mockResponse as any);

      let refreshed;
      await act(async () => {
        refreshed = await result.current.refreshLobehubSkillToken('linear');
      });

      expect(refreshed).toBe(false);
    });

    it('should return false on error', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      vi.mocked(toolsClient.market.connectRefresh.mutate).mockRejectedValue(
        new Error('Refresh failed'),
      );

      let refreshed;
      await act(async () => {
        refreshed = await result.current.refreshLobehubSkillToken('linear');
      });

      expect(refreshed).toBe(false);
    });
  });

  describe('refreshLobehubSkillTools', () => {
    it('should refresh tools for server', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState([createConnectedLinearServer()]));
      });

      const mockTools = {
        tools: [
          { name: 'createIssue', description: 'Create an issue', inputSchema: { type: 'object' } },
          { name: 'listIssues', description: 'List issues', inputSchema: { type: 'object' } },
        ],
      };
      vi.mocked(toolsClient.market.connectListTools.query).mockResolvedValue(mockTools as any);

      await act(async () => {
        await result.current.refreshLobehubSkillTools('linear');
      });

      expect((result.current.lobehubSkillServers ?? [])[0].tools).toHaveLength(2);
      expect((result.current.lobehubSkillServers ?? [])[0].tools![0].name).toBe('createIssue');
      expect((result.current.lobehubSkillServers ?? [])[0].tools![1].name).toBe('listIssues');
    });

    it('should do nothing when server not found', async () => {
      vi.mocked(toolsClient.market.connectListTools.query).mockClear();

      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      await act(async () => {
        await result.current.refreshLobehubSkillTools('non-existent');
      });

      // The action still calls the API, but the state update does nothing
      // since server is not found
    });

    it('should handle error gracefully', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState([createConnectedLinearServer()]));
      });

      vi.mocked(toolsClient.market.connectListTools.query).mockRejectedValue(
        new Error('Network error'),
      );

      await act(async () => {
        await result.current.refreshLobehubSkillTools('linear');
      });

      // Should not crash and server should remain unchanged
      expect((result.current.lobehubSkillServers ?? [])[0].tools).toBeUndefined();
    });
  });

  describe('revokeLobehubSkill', () => {
    it('should revoke skill and remove server from state', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(
          createSkillServerState([
            createConnectedLinearServer(),
            {
              identifier: 'github',
              name: 'GitHub',
              isConnected: true,
              status: LobehubSkillStatus.CONNECTED,
            },
          ]),
        );
      });

      vi.mocked(toolsClient.market.connectRevoke.mutate).mockResolvedValue({} as any);

      await act(async () => {
        await result.current.revokeLobehubSkill('linear');
      });

      expect(result.current.lobehubSkillServers).toHaveLength(1);
      expect((result.current.lobehubSkillServers ?? [])[0].identifier).toBe('github');
      expect(toolsClient.market.connectRevoke.mutate).toHaveBeenCalledWith({
        provider: 'linear',
      });
    });

    it('should track loading state during revoke', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState([createConnectedLinearServer()]));
      });

      let resolvePromise: (value: any) => void;
      const promise = new Promise((resolve) => {
        resolvePromise = resolve;
      });
      vi.mocked(toolsClient.market.connectRevoke.mutate).mockReturnValue(promise as any);

      const revokePromise = act(async () => {
        return result.current.revokeLobehubSkill('linear');
      });

      // Should be loading during revoke
      await waitFor(() => {
        expect(result.current.lobehubSkillLoadingIds.has('linear')).toBe(true);
      });

      // Resolve the promise
      resolvePromise!({});
      await revokePromise;

      // Should not be loading after completion
      expect(result.current.lobehubSkillLoadingIds.has('linear')).toBe(false);
    });

    it('should handle error gracefully', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState([createConnectedLinearServer()]));
      });

      vi.mocked(toolsClient.market.connectRevoke.mutate).mockRejectedValue(
        new Error('Revoke failed'),
      );

      await act(async () => {
        await result.current.revokeLobehubSkill('linear');
      });

      // Server should still be in state after error
      expect(result.current.lobehubSkillServers).toHaveLength(1);
      expect(result.current.lobehubSkillLoadingIds.has('linear')).toBe(false);
      // The reason stays on the row, so the settings list can show it in place.
      expect(result.current.lobehubSkillErrors.linear).toMatchObject({
        action: 'remove',
        message: 'Revoke failed',
      });
    });
  });

  describe('useFetchLobehubSkillConnections', () => {
    it('should not fetch when disabled', async () => {
      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      vi.mocked(toolsClient.market.connectListConnections.query).mockClear();

      renderHook(() => useToolStore.getState().useFetchLobehubSkillConnections(false), {
        wrapper: createSWRWrapper(),
      });

      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(toolsClient.market.connectListConnections.query).not.toHaveBeenCalled();
    });

    it('should not fetch when user is not signed in', async () => {
      act(() => {
        useToolStore.setState(createSkillServerState());
        useUserStore.setState({ isSignedIn: false });
      });

      vi.mocked(toolsClient.market.connectListConnections.query).mockClear();

      renderHook(() => useToolStore.getState().useFetchLobehubSkillConnections(true), {
        wrapper: createSWRWrapper(),
      });

      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(toolsClient.market.connectListConnections.query).not.toHaveBeenCalled();
    });

    it('should sync the connections into the replica view when enabled', async () => {
      act(() => {
        useToolStore.setState(createSkillServerState());
        useUserStore.setState({ isSignedIn: true });
      });

      const mockConnections = {
        connections: [
          {
            providerId: 'linear',
            icon: 'linear-icon',
            providerUsername: 'testuser',
            scopes: ['read'],
            tokenExpiresAt: '2024-12-31T00:00:00Z',
          },
        ],
      };
      vi.mocked(toolsClient.market.connectListConnections.query).mockResolvedValue(
        mockConnections as any,
      );
      vi.mocked(toolsClient.market.connectListTools.query).mockResolvedValue({
        provider: 'linear',
        tools: [],
      });

      renderHook(() => useToolStore.getState().useFetchLobehubSkillConnections(true), {
        wrapper: createSWRWrapper(),
      });

      await waitFor(() => {
        expect(toolsClient.market.connectListConnections.query).toHaveBeenCalled();
      });

      await waitFor(() => {
        expect(useToolStore.getState().lobehubSkillServers).toHaveLength(1);
      });
      expect(useToolStore.getState().lobehubSkillServers?.[0].identifier).toBe('linear');
      expect(useToolStore.getState().lobehubSkillServers?.[0].name).toBe('Linear');
      expect(useToolStore.getState().lobehubSkillServers?.[0].status).toBe(
        LobehubSkillStatus.CONNECTED,
      );
    });
  });

  describe('useFetchProviderTools', () => {
    it('should fetch, normalize and expose provider tools through the replica view', async () => {
      act(() => {
        useToolStore.setState({
          lobehubSkillToolsMap: {},
          lobehubSkillToolsReplica: createReplicaState(),
        });
      });

      vi.mocked(toolsClient.market.connectListTools.query).mockResolvedValue({
        provider: 'posthog',
        tools: [
          {
            description: 'Run a PostHog query',
            inputSchema: { properties: { query: { type: 'string' } }, type: 'object' },
            name: 'query',
          },
        ],
      } as any);

      const { result } = renderHook(
        () => useToolStore.getState().useFetchProviderTools('posthog'),
        { wrapper: createSWRWrapper() },
      );

      await waitFor(() => {
        expect(useToolStore.getState().lobehubSkillToolsMap.posthog).toEqual([
          {
            description: 'Run a PostHog query',
            inputSchema: { properties: { query: { type: 'string' } }, type: 'object' },
            name: 'query',
          },
        ]);
      });

      expect(toolsClient.market.connectListTools.query).toHaveBeenCalledWith({
        provider: 'posthog',
      });
      expect(typeof result.current.revalidate).toBe('function');
    });

    it('should not fetch tools when provider is undefined', async () => {
      vi.mocked(toolsClient.market.connectListTools.query).mockClear();

      act(() => {
        useToolStore.setState({
          lobehubSkillToolsMap: {},
          lobehubSkillToolsReplica: createReplicaState(),
        });
      });

      renderHook(() => useToolStore.getState().useFetchProviderTools(undefined), {
        wrapper: createSWRWrapper(),
      });

      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(toolsClient.market.connectListTools.query).not.toHaveBeenCalled();
      expect(useToolStore.getState().lobehubSkillToolsMap).toEqual({});
    });
  });

  describe('connection list identity', () => {
    it('keeps one row when the same provider connects twice', async () => {
      const { result } = renderHook(() => useToolStore());

      act(() => {
        useToolStore.setState(createSkillServerState());
      });

      vi.mocked(toolsClient.market.connectGetStatus.query).mockResolvedValue({
        connected: true,
        icon: 'linear-icon',
      } as any);
      vi.mocked(toolsClient.market.connectListTools.query).mockResolvedValue({
        provider: 'linear',
        tools: [],
      });

      await act(async () => {
        await result.current.checkLobehubSkillStatus('linear');
      });
      await act(async () => {
        await result.current.checkLobehubSkillStatus('linear');
      });

      expect(result.current.lobehubSkillServers).toHaveLength(1);
      expect(result.current.lobehubSkillServers?.[0].identifier).toBe('linear');
    });
  });
});
