/**
 * @vitest-environment happy-dom
 */
import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useTopicFilterDropdownMenu } from './useFilterMenu';

const scopeMock = vi.hoisted(() => ({ scope: null as null | { projectId: string } }));
const groupModeMock = vi.hoisted(() => ({ mode: 'byTime' as string }));
const preferenceMock = vi.hoisted(() => ({
  topicSortBy: 'updatedAt',
  topicIncludeCompleted: true,
  updatePreference: vi.fn(),
}));
const updateAgentModeMock = vi.hoisted(() => vi.fn());
const updateSourcesMock = vi.hoisted(() => vi.fn());
const sourcesMock = vi.hoisted(() => ({ channelsEnabled: true, sources: ['chat', 'bot'] }));

vi.mock('./hooks/useAgentTopicSources', () => ({
  useAgentTopicSources: () => ({ sources: sourcesMock.sources, updateSources: updateSourcesMock }),
}));

vi.mock('@/hooks/useChannelSidebarEnabled', () => ({
  useChannelSidebarEnabled: () => sourcesMock.channelsEnabled,
}));
const workspaceMock = vi.hoisted(() => ({
  hasActiveWorkspace: false,
  ownerId: 'agent-1' as string | undefined,
  setTopicOnlyMine: vi.fn(),
  topicOnlyMine: false,
}));

vi.mock('@/hooks/useTopicOnlyMine', () => ({
  useSetTopicOnlyMine: () => workspaceMock.setTopicOnlyMine,
  useTopicOnlyMine: () => workspaceMock.topicOnlyMine,
  useTopicOnlyMineOwnerId: () => workspaceMock.ownerId,
}));

vi.mock('@/business/client/hooks/useHasActiveWorkspace', () => ({
  useHasActiveWorkspace: () => workspaceMock.hasActiveWorkspace,
}));

vi.mock('./TopicListScope', () => ({
  useTopicListScope: () => scopeMock.scope,
}));

vi.mock('./useProjectTopicFilterItems', () => ({
  useProjectTopicFilterItems: () => () =>
    scopeMock.scope
      ? [
          { key: 'filter-status', type: 'submenu' },
          { key: 'filter-device', type: 'submenu' },
        ]
      : [],
}));

vi.mock('./hooks/useAgentTopicGroupMode', () => ({
  useAgentTopicGroupMode: () => ({
    topicGroupMode: groupModeMock.mode,
    updateTopicGroupMode: updateAgentModeMock,
  }),
}));

vi.mock('@/store/user', () => ({
  useUserStore: (selector: (state: unknown) => unknown) =>
    selector({
      updatePreference: preferenceMock.updatePreference,
    }),
}));

vi.mock('@/store/user/selectors', () => ({
  preferenceSelectors: {
    topicSortBy: () => preferenceMock.topicSortBy,
    topicIncludeCompleted: () => preferenceMock.topicIncludeCompleted,
  },
}));

const organizeLabels = (items: any[]): string[] => {
  const organize = items.find((item) => item.key === 'organize');
  return organize.children.map((child: any) => child.label);
};

const filterGroup = (items: any[]) => items.find((item) => item.key === 'filter');

describe('useTopicFilterDropdownMenu group modes', () => {
  beforeEach(() => {
    scopeMock.scope = null;
    groupModeMock.mode = 'byTime';
    vi.clearAllMocks();
  });

  /** @example A single agent's own sidebar groups by device but never by agent. */
  it('offers by device but hides by agent in an unscoped agent sidebar', () => {
    const { result } = renderHook(() => useTopicFilterDropdownMenu());

    expect(organizeLabels(result.current())).toEqual([
      'filter.groupMode.byStatus',
      'filter.groupMode.byTime',
      'filter.groupMode.byProject',
      'filter.groupMode.byDevice',
      'filter.groupMode.flat',
    ]);
  });

  /** @example The project sidebar offers by agent and by device, and drops by project because it is already one project. */
  it('offers by agent first, then by device but not by project inside a project-scoped list', () => {
    scopeMock.scope = { projectId: 'prj-1' };

    const { result } = renderHook(() => useTopicFilterDropdownMenu());

    expect(organizeLabels(result.current())).toEqual([
      'filter.groupMode.byAgent',
      'filter.groupMode.byStatus',
      'filter.groupMode.byTime',
      'filter.groupMode.byDevice',
      'filter.groupMode.flat',
    ]);
  });

  it('puts the status and device filters ahead of the archived toggle inside a project, without the agent-level source filter', () => {
    scopeMock.scope = { projectId: 'prj-1' };

    const { result } = renderHook(() => useTopicFilterDropdownMenu());
    const filter = result.current().find((item: any) => item.key === 'filter') as any;

    expect(filter.children.map((child: any) => child.key)).toEqual([
      'filter-status',
      'filter-device',
      'showCompleted',
    ]);
  });

  it('offers the source filter and the archived toggle in an agent sidebar', () => {
    const { result } = renderHook(() => useTopicFilterDropdownMenu());
    const filter = result.current().find((item: any) => item.key === 'filter') as any;

    expect(filter.children.map((child: any) => child.key)).toEqual([
      'filter-source',
      'showCompleted',
    ]);
  });

  it('adds a picked source in menu order and keeps the last one picked', () => {
    const { result } = renderHook(() => useTopicFilterDropdownMenu());
    const source = filterGroup(result.current()).children.find(
      (child: any) => child.key === 'filter-source',
    );
    const option = (key: string) => source.children.find((child: any) => child.key === key);

    expect(option('source-chat').disabled).toBe(false);
    option('source-webhook').onClick();
    expect(updateSourcesMock).toHaveBeenCalledWith(['chat', 'bot', 'webhook']);
    option('source-chat').onClick();
    expect(updateSourcesMock).toHaveBeenCalledWith(['bot']);
  });

  describe('Channel source', () => {
    const sourceOptions = () => {
      const { result } = renderHook(() => useTopicFilterDropdownMenu());
      return filterGroup(result.current()).children.find(
        (child: any) => child.key === 'filter-source',
      );
    };
    const option = (key: string) =>
      sourceOptions().children.find((child: any) => child.key === key);

    beforeEach(() => {
      sourcesMock.channelsEnabled = true;
      sourcesMock.sources = ['chat', 'bot'];
    });

    it('is offered right after chat while channels are on', () => {
      expect(
        sourceOptions()
          .children.map((child: any) => child.key)
          .slice(0, 3),
      ).toEqual(['source-chat', 'source-channel', 'source-bot']);
      option('source-channel').onClick();
      expect(updateSourcesMock).toHaveBeenCalledWith(['chat', 'channel', 'bot']);
    });

    it('never counts as the last topic-list source', () => {
      sourcesMock.sources = ['chat', 'channel'];

      expect(option('source-chat').disabled).toBe(true);
      expect(option('source-channel').disabled).toBe(false);
      option('source-channel').onClick();
      expect(updateSourcesMock).toHaveBeenCalledWith(['chat']);
    });

    it('is hidden while Channels are off in the outer sidebar, keeping a default or stored pick', () => {
      sourcesMock.channelsEnabled = false;
      sourcesMock.sources = ['chat', 'channel', 'bot'];

      expect(option('source-channel')).toBeUndefined();
      expect(sourceOptions().label).toBe('filter.bySource');
      option('source-webhook').onClick();
      expect(updateSourcesMock).toHaveBeenCalledWith(['chat', 'channel', 'bot', 'webhook']);
    });
  });
});

describe('useTopicFilterDropdownMenu only-mine filter', () => {
  beforeEach(() => {
    scopeMock.scope = null;
    workspaceMock.hasActiveWorkspace = false;
    workspaceMock.topicOnlyMine = false;
    workspaceMock.ownerId = 'agent-1';
    vi.clearAllMocks();
  });

  /** @example Every personal topic is the caller's, so the filter would do nothing there. */
  it('hides the only-mine filter outside a workspace', () => {
    const { result } = renderHook(() => useTopicFilterDropdownMenu());

    const keys = filterGroup(result.current()).children.map((child: any) => child.key);
    expect(keys).toEqual(['filter-source', 'showCompleted']);
  });

  /** @example Turning it on for one agent must not filter every other agent's list. */
  it("toggles the current agent's own local only-mine choice inside a workspace", () => {
    workspaceMock.hasActiveWorkspace = true;

    const { result } = renderHook(() => useTopicFilterDropdownMenu());
    const item = filterGroup(result.current()).children.find(
      (child: any) => child.key === 'onlyMine',
    );

    expect(item.label).toBe('filter.onlyMine');
    item.onClick();
    expect(workspaceMock.setTopicOnlyMine).toHaveBeenCalledWith('agent-1', true);
  });

  it('hides the only-mine filter until the list knows its agent', () => {
    workspaceMock.hasActiveWorkspace = true;
    workspaceMock.ownerId = undefined;

    const { result } = renderHook(() => useTopicFilterDropdownMenu());

    const keys = filterGroup(result.current()).children.map((child: any) => child.key);
    expect(keys).toEqual(['filter-source', 'showCompleted']);
  });
});
