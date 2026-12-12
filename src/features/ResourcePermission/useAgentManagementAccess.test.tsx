import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAgentManagementAccess } from './useAgentManagementAccess';

const testState = vi.hoisted(() => ({
  activeWorkspaceId: 'workspace-1' as string | null,
  agent: undefined as
    { visibility?: 'private' | 'public'; workspaceId?: string | null } | undefined,
  permission: {
    canManageResource: false,
    isAccessConfirmed: true,
    isAccessResolved: true,
  },
  requestedResourceId: undefined as string | undefined,
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => testState.activeWorkspaceId,
}));

vi.mock('@/features/ResourcePermission/useResourceAccess', () => ({
  useResourceAccess: (_type: string, resourceId?: string) => {
    testState.requestedResourceId = resourceId;
    return testState.permission;
  },
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (state: { agentMap: Record<string, unknown> }) => unknown) =>
    selector({ agentMap: testState.agent ? { 'agent-1': testState.agent } : {} }),
}));

vi.mock('@/store/agent/selectors', () => ({
  agentByIdSelectors: {
    getAgentById: (agentId: string) => (state: { agentMap: Record<string, unknown> }) =>
      state.agentMap[agentId],
  },
}));

describe('useAgentManagementAccess', () => {
  beforeEach(() => {
    testState.activeWorkspaceId = 'workspace-1';
    testState.agent = undefined;
    testState.requestedResourceId = undefined;
    testState.permission.canManageResource = false;
    testState.permission.isAccessConfirmed = true;
    testState.permission.isAccessResolved = true;
  });

  it('fails closed while the Agent identity is loading', () => {
    const { result } = renderHook(() => useAgentManagementAccess('agent-1'));

    expect(result.current).toEqual({ canManageAgent: false, isAccessLoading: true });
  });

  it('uses server-confirmed management access for public Workspace Agents', () => {
    testState.agent = { visibility: 'public', workspaceId: 'workspace-1' };
    testState.permission.canManageResource = true;

    const { result } = renderHook(() => useAgentManagementAccess('agent-1'));

    expect(result.current).toEqual({ canManageAgent: true, isAccessLoading: false });
  });

  it('does not treat an ordinary public-resource editor as an Agent manager', () => {
    testState.agent = { visibility: 'public', workspaceId: 'workspace-1' };

    const { result } = renderHook(() => useAgentManagementAccess('agent-1'));

    expect(result.current).toEqual({ canManageAgent: false, isAccessLoading: false });
  });

  it('keeps personal and private Agents owner-controlled', () => {
    testState.agent = { visibility: 'private', workspaceId: 'workspace-1' };

    const { result } = renderHook(() => useAgentManagementAccess('agent-1'));

    expect(result.current).toEqual({ canManageAgent: true, isAccessLoading: false });
  });

  it('waits for a server answer before publishing from a persisted record', () => {
    testState.agent = { visibility: 'public', workspaceId: 'workspace-1' };
    testState.permission.isAccessConfirmed = false;

    const { result } = renderHook(() => useAgentManagementAccess('agent-1'));

    expect(result.current).toEqual({ canManageAgent: false, isAccessLoading: true });
  });

  it('does not check access for a public Agent from another Workspace', () => {
    testState.agent = { visibility: 'public', workspaceId: 'workspace-2' };
    testState.permission.canManageResource = true;

    const { result } = renderHook(() => useAgentManagementAccess('agent-1'));

    expect(testState.requestedResourceId).toBeUndefined();
    expect(result.current).toEqual({ canManageAgent: false, isAccessLoading: false });
  });

  it('checks access for a public Agent in the active Workspace', () => {
    testState.agent = { visibility: 'public', workspaceId: 'workspace-1' };

    renderHook(() => useAgentManagementAccess('agent-1'));

    expect(testState.requestedResourceId).toBe('agent-1');
  });

  it('keeps the personal-space path unchanged for Workspace Agents', () => {
    testState.activeWorkspaceId = null;
    testState.agent = { visibility: 'public', workspaceId: 'workspace-2' };
    testState.permission.canManageResource = true;

    const { result } = renderHook(() => useAgentManagementAccess('agent-1'));

    expect(testState.requestedResourceId).toBe('agent-1');
    expect(result.current).toEqual({ canManageAgent: true, isAccessLoading: false });
  });
});
