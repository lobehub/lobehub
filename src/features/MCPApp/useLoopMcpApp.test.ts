// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useLoopMcpApp } from './useLoopMcpApp';

const mocks = vi.hoisted(() => ({
  apps: true,
  installation: 'original',
  query: vi.fn(),
  user: 'owner',
  workspace: 'one',
}));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => mocks.workspace,
}));
vi.mock('@/store/serverConfig', () => ({
  serverConfigSelectors: { enableMcpApps: 'apps' },
  useServerConfigStore: () => mocks.apps,
}));
vi.mock('./connectorForTool', () => ({
  connectorForTool: () => () => ({
    id: mocks.installation,
    tools: [],
  }),
}));
vi.mock('@/store/tool', () => ({
  useToolStore: (selector: (s: object) => unknown) => selector({}),
}));
vi.mock('@/store/user', () => ({ useUserStore: () => mocks.user }));
vi.mock('@/store/user/slices/auth/selectors', () => ({ userProfileSelectors: { userId: 'id' } }));
vi.mock('@/libs/trpc/client', () => ({
  lambdaClient: { connector: { getLoopAppState: { query: mocks.query } } },
}));

const marked = { loopMcpApp: true };
const view = { content: [], _meta: { private: 'only the owner' } };
const input = {
  agentId: 'agent',
  apiName: 'inspect',
  identifier: 'connector',
  messageId: 'message',
  toolCallId: 'call',
};
const options = { ...input, enabled: true };

beforeEach(() => {
  mocks.apps = true;
  mocks.installation = 'original';
  mocks.user = 'owner';
  mocks.workspace = 'one';
  mocks.query.mockReset().mockResolvedValue(view);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('private MCP app projection', () => {
  it('does not fetch ordinary or closed results and preserves legacy rendering', () => {
    const legacy = { mcpApp: { resourceUri: 'ui://existing' } };
    const { result, unmount } = renderHook(() => useLoopMcpApp(legacy, options));
    expect(result.current).toBe(legacy);
    unmount();
    const closed = renderHook(() => useLoopMcpApp(marked, { ...options, enabled: false }));
    expect(closed.result.current).toBeUndefined();
    closed.unmount();
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it('releases state when hidden, reauthorizes on return, and drops a revoked or unsupported view', async () => {
    const { result, unmount } = renderHook(() => useLoopMcpApp(marked, options));
    await waitFor(() => expect(result.current).toEqual(view));
    expect(mocks.query).toHaveBeenCalledWith(input, { signal: expect.any(AbortSignal) });
    const { signal } = mocks.query.mock.calls[0][1];
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(signal.aborted).toBe(true);
    expect(result.current).toBeUndefined();
    mocks.query.mockResolvedValue(null);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(2));
    expect(result.current).toBeUndefined();
    unmount();
    expect(mocks.query.mock.calls[1][1].signal.aborted).toBe(true);
  });
  it('clears a private view when a connector is replaced without changing the principal', async () => {
    const { result, rerender, unmount } = renderHook(() => useLoopMcpApp(marked, options));
    await waitFor(() => expect(result.current).toEqual(view));
    mocks.query.mockResolvedValue(null);
    mocks.installation = 'replacement';
    rerender();
    expect(result.current).toBeUndefined();
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(2));
    expect(result.current).toBeUndefined();
    unmount();
  });
  it('rejects a late result from a previous principal or workspace', async () => {
    let resolve!: (result: unknown) => void;
    mocks.query.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const { result, rerender, unmount } = renderHook(() => useLoopMcpApp(marked, options));
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(1));
    mocks.workspace = 'two';
    mocks.query.mockResolvedValue(null);
    rerender();
    expect(result.current).toBeUndefined();
    await act(async () => {
      resolve(view);
    });
    expect(result.current).toBeUndefined();
    mocks.user = 'another';
    mocks.query.mockRejectedValue(new Error('old host'));
    rerender();
    await waitFor(() => expect(mocks.query).toHaveBeenCalledTimes(3));
    expect(result.current).toBeUndefined();
    mocks.apps = false;
    rerender();
    expect(result.current).toBeUndefined();
    unmount();
  });
});
