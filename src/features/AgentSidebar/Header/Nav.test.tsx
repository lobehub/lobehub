/**
 * @vitest-environment happy-dom
 */
import type * as LobeUI from '@lobehub/ui';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import Nav from './index';

vi.mock('./Agent', () => ({ default: () => null }));
vi.mock('@/business/client/features/AgentSidebarHeaderAction', () => ({
  default: ({ agentId }: { agentId: string }) => <span>header-action:{agentId}</span>,
}));
const platformMock = vi.hoisted(() => ({ isMacDesktop: true }));
vi.mock('@/features/NavPanel/ToggleLeftPanelButton', () => ({
  default: () => null,
  get isMacDesktop() {
    return platformMock.isMacDesktop;
  },
}));
vi.mock('@lobehub/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof LobeUI>();
  return {
    ...actual,
    // Real ActionIcon only surfaces `title` through a hover Tooltip, which
    // happy-dom cannot open; a plain button keeps the hover label assertable.
    ActionIcon: ({
      'aria-label': ariaLabel,
      onClick,
      title,
    }: {
      'aria-label'?: string;
      'onClick'?: () => void;
      'title'?: ReactNode;
    }) => (
      <button
        aria-label={ariaLabel}
        data-hover-title={typeof title === 'string' ? title : undefined}
        type="button"
        onClick={onClick}
      />
    ),
  };
});
vi.mock('@/features/NavPanel/backOrigin', () => ({ useBackButtonProps: () => ({}) }));
vi.mock('@/features/NavPanel/SideBarHeaderLayout', () => ({
  default: ({ left, right }: { left: ReactNode; right?: ReactNode }) => (
    <header>
      {left}
      {right}
    </header>
  ),
}));

const mutateMock = vi.hoisted(() => vi.fn());
const openNewTopicOrSaveTopicMock = vi.hoisted(() => vi.fn());
const pushMock = vi.hoisted(() => vi.fn());
const switchTopicMock = vi.hoisted(() => vi.fn());
const toggleCommandMenuMock = vi.hoisted(() => vi.fn());
const useParamsMock = vi.hoisted(() => vi.fn());
const usePathnameMock = vi.hoisted(() => vi.fn());
const locationMock = vi.hoisted(() => ({ search: '' }));
const permissionMock = vi.hoisted(() => ({
  create_content: true,
  edit_own_content: true,
}));
const labMock = vi.hoisted(() => ({
  enableSelfLearning: true,
  enableGoals: true,
}));
const resourceAccessMock = vi.hoisted(() => ({ canEditResource: true, isAccessResolved: true }));
vi.mock('@/features/ResourcePermission/useResourceAccess', () => ({
  useResourceAccess: () => resourceAccessMock,
}));

vi.mock('react-router', async () => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  const actual = (await vi.importActual('react-router')) as typeof import('react-router');

  return {
    ...actual,
    useParams: useParamsMock,
  };
});

vi.mock('@/features/NavPanel/components/NavItem', () => ({
  default: ({
    active,
    disabled,
    onClick,
    title,
  }: {
    active?: boolean;
    disabled?: boolean;
    onClick?: () => void;
    title: ReactNode;
  }) => (
    <button data-active={String(active)} disabled={disabled} type="button" onClick={onClick}>
      {title}
    </button>
  ),
}));

vi.mock('@/hooks/useQueryRoute', () => ({
  useQueryRoute: () => ({
    push: pushMock,
  }),
}));

vi.mock('@/hooks/useActiveLocation', () => ({
  useActiveLocation: () => ({
    hash: '',
    pathname: usePathnameMock(),
    search: locationMock.search,
  }),
}));

vi.mock('@/libs/swr', () => ({
  useActionSWR: () => ({
    mutate: mutateMock,
  }),
}));

vi.mock('@/hooks/usePermission', () => ({
  usePermission: (action: keyof typeof permissionMock) => ({
    allowed: permissionMock[action],
    reason: permissionMock[action] ? '' : 'requires member',
  }),
}));

// Nav no longer reads the agent store, but its transitive imports pull it in —
// and the real module drags `lucide-react` icon internals through this file's
// icon mock. Keep the stub so the module graph stays inert here.
vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: (state: Record<string, unknown>) => unknown) => selector({}),
}));

const ownedSkillsMock = vi.hoisted(() => ({ list: undefined as { id: string }[] | undefined }));
vi.mock('@/store/agentOwnedSkill', () => ({
  agentOwnedSkillActions: { useFetchSkillList: () => ({}) },
  agentOwnedSkillSelectors: { getSkillList: () => () => ownedSkillsMock.list },
  useAgentOwnedSkillStore: (selector: (state: Record<string, unknown>) => unknown) => selector({}),
}));

vi.mock('@/store/chat', () => ({
  useChatStore: (
    selector: (state: {
      openNewTopicOrSaveTopic: () => void;
      switchTopic: (topicId: string | null, options?: unknown) => void;
    }) => unknown,
  ) =>
    selector({
      openNewTopicOrSaveTopic: openNewTopicOrSaveTopicMock,
      switchTopic: switchTopicMock,
    }),
}));

vi.mock('@/store/global', () => ({
  useGlobalStore: (
    selector: (state: {
      toggleCommandMenu: (open: boolean, options?: { mode?: string; typeFilter?: string }) => void;
    }) => unknown,
  ) => selector({ toggleCommandMenu: toggleCommandMenuMock }),
}));

interface ServerConfigTestState {
  featureFlags: { isAgentEditable: boolean | undefined };
  serverConfigInit: boolean;
}

const serverConfigMock = vi.hoisted((): ServerConfigTestState => ({
  featureFlags: { isAgentEditable: true },
  serverConfigInit: true,
}));

vi.mock('@/store/serverConfig', () => ({
  featureFlagsSelectors: (state: ServerConfigTestState) => state.featureFlags,
  useServerConfigStore: (selector: (state: ServerConfigTestState) => unknown) =>
    selector(serverConfigMock),
}));

vi.mock('@/store/user', () => ({
  useUserStore: (selector: (state: unknown) => unknown) =>
    selector({ isUserStateInit: true, preference: { lab: labMock } }),
}));

vi.mock('@/store/user/selectors', () => ({
  userGeneralSettingsSelectors: { interfaceDensity: () => 'loose' },
  labPreferSelectors: {
    enableSelfLearning: (state: { preference: { lab?: { enableSelfLearning?: boolean } } }) =>
      state.preference.lab?.enableSelfLearning ?? false,
  },
}));

describe('Agent sidebar header nav', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    mutateMock.mockReset();
    openNewTopicOrSaveTopicMock.mockReset();
    pushMock.mockReset();
    switchTopicMock.mockReset();
    toggleCommandMenuMock.mockReset();
    useParamsMock.mockReset();
    usePathnameMock.mockReset();
    locationMock.search = '';
    serverConfigMock.featureFlags.isAgentEditable = true;
    permissionMock.create_content = true;
    permissionMock.edit_own_content = true;
    labMock.enableSelfLearning = true;
    labMock.enableGoals = true;
    resourceAccessMock.canEditResource = true;
    resourceAccessMock.isAccessResolved = true;
    platformMock.isMacDesktop = true;
    ownedSkillsMock.list = undefined;

    useParamsMock.mockReturnValue({ aid: 'agt_eH4zL98zBx5u', topicId: 'tpc_2FCHvjS7d4CA' });
  });

  it('returns to the agent chat route before opening a new topic from a topic page document route', () => {
    usePathnameMock.mockReturnValue(
      '/agent/agt_eH4zL98zBx5u/tpc_2FCHvjS7d4CA/page/docs_9B8hFkmEOZyPZb60',
    );

    render(<Nav />);

    fireEvent.click(screen.getByRole('button', { name: 'actions.addNewTopic' }));

    expect(pushMock).toHaveBeenCalledWith('/agent/agt_eH4zL98zBx5u');
    expect(mutateMock).toHaveBeenCalledTimes(1);
  });

  it('pushes the agent chat route even when already on it', () => {
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

    render(<Nav />);

    fireEvent.click(screen.getByRole('button', { name: 'actions.addNewTopic' }));

    expect(pushMock).toHaveBeenCalledWith('/agent/agt_eH4zL98zBx5u');
    expect(mutateMock).toHaveBeenCalledTimes(1);
  });

  it('disables starting a new topic for workspace viewers', () => {
    permissionMock.create_content = false;
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u/channel');

    render(<Nav />);

    const startButton = screen.getByRole('button', { name: 'actions.addNewTopic' });
    expect(startButton).toBeDisabled();

    fireEvent.click(startButton);

    expect(pushMock).not.toHaveBeenCalled();
    expect(mutateMock).not.toHaveBeenCalled();
  });

  it('no longer offers a standalone message channels entry', () => {
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

    render(<Nav />);

    expect(screen.queryByRole('button', { name: 'tab.integration' })).not.toBeInTheDocument();
  });

  it.each([
    ['/agent/agt_eH4zL98zBx5u/profile'],
    ['/agent/agt_eH4zL98zBx5u/channel'],
    ['/agent/agt_eH4zL98zBx5u/channel/slack'],
    ['/agent/agt_eH4zL98zBx5u/statistics'],
  ])('keeps the mobile settings entry active on %s', (pathname) => {
    vi.stubGlobal('__MOBILE__', true);
    usePathnameMock.mockReturnValue(pathname);

    render(<Nav />);

    expect(screen.getByRole('button', { name: 'tab.settings' })).toHaveAttribute(
      'data-active',
      'true',
    );
  });

  it('opens the agent settings from the row below Skills', () => {
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

    render(<Nav />);
    const labels = screen.getAllByRole('button').map((button) => button.textContent);
    expect(labels.indexOf('tab.settings')).toBe(labels.indexOf('tab.skills') + 1);
    fireEvent.click(screen.getByRole('button', { name: 'tab.settings' }));

    expect(switchTopicMock).toHaveBeenCalledWith(null, { skipRefreshMessage: true });
    expect(pushMock).toHaveBeenCalledWith('/agent/agt_eH4zL98zBx5u/profile');
  });

  it('leaves the end of the header to the deployment', () => {
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

    render(<Nav />);

    expect(screen.getByRole('banner')).toHaveTextContent('header-action:agt_eH4zL98zBx5u');
  });

  it('opens search from the header, not from the nav list, in the macOS app', () => {
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

    render(<Nav />);
    const searchButton = screen.getByRole('button', { name: 'tab.search' });
    expect(screen.getByRole('banner')).toContainElement(searchButton);
    expect(screen.getAllByRole('button', { name: 'tab.search' })).toHaveLength(1);
    fireEvent.click(searchButton);

    expect(toggleCommandMenuMock).toHaveBeenCalledWith(true, {
      mode: 'search',
      typeFilter: 'topic',
    });
  });

  // Web, mobile and the Windows app show the panel toggle in the header, which
  // leaves no room for search there.
  it('keeps search as a nav row outside the macOS app', () => {
    platformMock.isMacDesktop = false;
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

    render(<Nav />);
    const searchButton = screen.getByRole('button', { name: 'tab.search' });
    expect(screen.getByRole('banner')).not.toContainElement(searchButton);
    expect(screen.getAllByRole('button', { name: 'tab.search' })).toHaveLength(1);
    expect(searchButton).toHaveTextContent('tab.search');
    fireEvent.click(searchButton);

    expect(toggleCommandMenuMock).toHaveBeenCalledWith(true, {
      mode: 'search',
      typeFilter: 'topic',
    });
  });

  it('keeps header search for members who cannot open the profile', () => {
    permissionMock.edit_own_content = false;
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

    render(<Nav />);

    expect(screen.getByRole('banner')).toContainElement(
      screen.getByRole('button', { name: 'tab.search' }),
    );
    expect(screen.queryByRole('button', { name: 'tab.settings' })).toBeNull();
  });

  it('shows the search label on hover', () => {
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

    render(<Nav />);

    expect(screen.getByRole('button', { name: 'tab.search' })).toHaveAttribute(
      'data-hover-title',
      'tab.search',
    );
  });

  it.each([
    [false, false],
    [false, undefined],
    [true, false],
    [true, undefined],
  ])('hides profile when mobile=%s and isAgentEditable=%s', (mobile, isAgentEditable) => {
    vi.stubGlobal('__MOBILE__', mobile);
    serverConfigMock.featureFlags.isAgentEditable = isAgentEditable;
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

    render(<Nav />);

    expect(screen.queryByRole('button', { name: 'tab.settings' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'title' })).toBeInTheDocument();
  });

  it('opens the combined entry even when a previous Goals preference is false', () => {
    labMock.enableGoals = false;
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

    render(<Nav />);
    fireEvent.click(screen.getByRole('button', { name: 'tab.goalsAndTasks' }));

    expect(switchTopicMock).toHaveBeenCalledWith(null, { skipRefreshMessage: true });
    expect(pushMock).toHaveBeenCalledWith('/agent/agt_eH4zL98zBx5u/tasks', {
      query: { collection: null },
    });
  });

  it.each([
    '/agent/agt_eH4zL98zBx5u/goals',
    '/agent/agt_eH4zL98zBx5u/goal/example',
    '/agent/agt_eH4zL98zBx5u/tasks',
    '/agent/agt_eH4zL98zBx5u/task/task_2FCHvjS7d4CA',
  ])('keeps the tasks entry active on %s', (pathname) => {
    usePathnameMock.mockReturnValue(pathname);

    render(<Nav />);

    expect(screen.getByRole('button', { name: 'tab.goalsAndTasks' })).toHaveAttribute(
      'data-active',
      'true',
    );
  });

  it('opens scheduled tasks from their own entry below tasks and goals', () => {
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

    render(<Nav />);

    const labels = screen.getAllByRole('button').map((button) => button.textContent);
    expect(labels.indexOf('taskList.scheduled.title')).toBe(
      labels.indexOf('tab.goalsAndTasks') + 1,
    );
    fireEvent.click(screen.getByRole('button', { name: 'taskList.scheduled.title' }));

    expect(switchTopicMock).toHaveBeenCalledWith(null, { skipRefreshMessage: true });
    expect(pushMock).toHaveBeenCalledWith('/agent/agt_eH4zL98zBx5u/tasks', {
      query: { collection: 'scheduled' },
    });
  });

  it('opens the first own skill from the Skills entry below scheduled tasks', () => {
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');
    ownedSkillsMock.list = [{ id: 'skl_first' }, { id: 'skl_second' }];

    render(<Nav />);

    const labels = screen.getAllByRole('button').map((button) => button.textContent);
    expect(labels.indexOf('tab.skills')).toBe(labels.indexOf('taskList.scheduled.title') + 1);
    fireEvent.click(screen.getByRole('button', { name: 'tab.skills' }));

    expect(switchTopicMock).toHaveBeenCalledWith(null, { skipRefreshMessage: true });
    expect(pushMock).toHaveBeenCalledWith('/agent/agt_eH4zL98zBx5u/skills/skl_first', {
      query: { collection: null },
    });
  });

  it('opens the profile Skills tab when the agent owns no skill yet', () => {
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');
    ownedSkillsMock.list = [];

    render(<Nav />);
    fireEvent.click(screen.getByRole('button', { name: 'tab.skills' }));

    expect(pushMock).toHaveBeenCalledWith('/agent/agt_eH4zL98zBx5u/skills', {
      query: { collection: null },
    });
  });

  it('lights only the scheduled entry on the legacy scheduled tab link', () => {
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u/tasks');
    locationMock.search = '?collection=scheduled';

    render(<Nav />);

    expect(screen.getByRole('button', { name: 'taskList.scheduled.title' })).toHaveAttribute(
      'data-active',
      'true',
    );
    expect(screen.getByRole('button', { name: 'tab.goalsAndTasks' })).toHaveAttribute(
      'data-active',
      'false',
    );
  });

  it('keeps the scheduled entry unlit on the ordinary task list', () => {
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u/tasks');
    locationMock.search = '?view=list';

    render(<Nav />);

    expect(screen.getByRole('button', { name: 'taskList.scheduled.title' })).toHaveAttribute(
      'data-active',
      'false',
    );
  });

  it('moves self-evolving into the profile group for members who can open it', () => {
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

    render(<Nav />);

    expect(screen.queryByRole('button', { name: 'title' })).toBeNull();
    expect(screen.getByRole('button', { name: 'tab.settings' })).toBeInTheDocument();
  });

  it('keeps self-evolving reachable when the profile entry is hidden', () => {
    permissionMock.edit_own_content = false;
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

    render(<Nav />);
    expect(screen.queryByRole('button', { name: 'tab.settings' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'title' }));

    expect(switchTopicMock).toHaveBeenCalledWith(null, { skipRefreshMessage: true });
    expect(pushMock).toHaveBeenCalledWith('/agent/agt_eH4zL98zBx5u/self-evolving');
  });

  describe('on mobile, where the profile Segmented has no room for it', () => {
    beforeEach(() => {
      vi.stubGlobal('__MOBILE__', true);
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('lights only the self-evolving entry on its own route', () => {
      usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u/self-evolving/dom_1');

      render(<Nav />);

      expect(screen.getByRole('button', { name: 'title' })).toHaveAttribute('data-active', 'true');
      expect(screen.getByRole('button', { name: 'tab.settings' })).toHaveAttribute(
        'data-active',
        'false',
      );
    });

    // The surface is opt-in WIP, so the entry must disappear with the Labs toggle
    // rather than lead everyone to a page whose data pipeline isn't running yet.
    it('hides the entry when the labs toggle is off', () => {
      labMock.enableSelfLearning = false;
      usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

      render(<Nav />);

      expect(screen.queryByRole('button', { name: 'title' })).toBeNull();
    });
  });

  it('opens tasks from the combined entry', () => {
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

    render(<Nav />);

    const labels = screen.getAllByRole('button').map((button) => button.textContent);
    expect(labels).not.toContain('goalList.title');
    expect(labels).not.toContain('tab.tasks');
    fireEvent.click(screen.getByRole('button', { name: 'tab.goalsAndTasks' }));
    expect(pushMock).toHaveBeenCalledWith('/agent/agt_eH4zL98zBx5u/tasks', {
      query: { collection: null },
    });
  });

  // The full topic page is reached from the Topics section header arrow, not a
  // nav entry that duplicated the section right below it.
  it('has no Topics nav entry', () => {
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u/topics');

    render(<Nav />);

    expect(screen.queryByRole('button', { name: 'management.sidebarEntry' })).toBeNull();
  });

  // r1018 issue 7: in a workspace, `useResourceAccess` reports the edit check as
  // permissive while `getGeneralAccess` is in flight (`canEditResource: true`,
  // `isAccessResolved: false`). The profile entry must not vanish for that
  // window — it used to disappear right after opening an agent and only
  // reappear once the batched request returned.
  it('keeps the profile entry visible while workspace resource access is still loading', () => {
    resourceAccessMock.canEditResource = true;
    resourceAccessMock.isAccessResolved = false;
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

    render(<Nav />);

    expect(screen.getByRole('button', { name: 'tab.settings' })).toBeInTheDocument();
  });

  it('hides the profile entry once the server confirms the member cannot edit the agent', () => {
    resourceAccessMock.canEditResource = false;
    resourceAccessMock.isAccessResolved = true;
    usePathnameMock.mockReturnValue('/agent/agt_eH4zL98zBx5u');

    render(<Nav />);

    expect(screen.queryByRole('button', { name: 'tab.settings' })).toBeNull();
  });
});
