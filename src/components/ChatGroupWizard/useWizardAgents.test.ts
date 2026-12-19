/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useHomeStore } from '@/store/home';
import { initialAgentListState } from '@/store/home/slices/agentList/initialState';

import { useWizardAgents } from './useWizardAgents';

// The sidebar list sync is the replica's concern; here the list is already local.
vi.mock('@/hooks/useFetchAgentList', () => ({
  useFetchAgentList: () => ({ error: undefined, isRevalidating: false, mutate: vi.fn() }),
}));

const sidebarAgent = (id: string, updatedAt: string, extra: Record<string, unknown> = {}) => ({
  avatar: null,
  description: null,
  id,
  pinned: false,
  title: id,
  type: 'agent' as const,
  updatedAt: new Date(updatedAt),
  ...extra,
});

describe('useWizardAgents', () => {
  beforeEach(() => {
    act(() =>
      useHomeStore.setState({
        ...initialAgentListState,
        isAgentListInit: true,
        pinnedAgents: [sidebarAgent('agt_garden', '2026-03-01', { title: 'Garden Planner' })],
        ungroupedAgents: [
          sidebarAgent('agt_recipe', '2026-02-01', { title: 'Recipe Helper' }),
          sidebarAgent('agt_named', '2026-01-01', { name: 'Ada', title: 'Research Assistant' }),
          sidebarAgent('grp_chat', '2026-04-01', { title: 'Existing Group', type: 'group' }),
        ],
      }),
    );
  });

  // The wizard used to read the session store, which nothing loads any more, so
  // "Current agents" stayed empty while the sidebar listed the user's agents.
  it('offers the agents from the sidebar list, without chat groups', () => {
    const { result } = renderHook(() => useWizardAgents(''));

    expect(result.current.availableAgents.map((agent) => agent.id)).toEqual([
      'agt_garden',
      'agt_recipe',
      'agt_named',
    ]);
    expect(result.current.filteredAgents).toBe(result.current.availableAgents);
  });

  it('matches the search term against name, title and description', () => {
    const { result: byName } = renderHook(() => useWizardAgents(' ada '));
    const { result: byTitle } = renderHook(() => useWizardAgents('recipe'));

    expect(byName.current.filteredAgents.map((agent) => agent.id)).toEqual(['agt_named']);
    expect(byTitle.current.filteredAgents.map((agent) => agent.id)).toEqual(['agt_recipe']);
  });
});
