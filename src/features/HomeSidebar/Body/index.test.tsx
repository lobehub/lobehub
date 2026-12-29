import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CHANNELS_HIDDEN_BY_DEFAULT,
  GENERATION_IN_MORE_BY_DEFAULT,
} from '@/store/global/selectors/systemStatus';

import Body from './index';

interface MockGlobalState {
  status: {
    hiddenSidebarSections?: string[];
    sidebarExpandedKeys?: string[];
    sidebarItems?: string[];
  };
  updateSystemStatus: (patch: Partial<MockGlobalState['status']>) => void;
}

interface MockNavItem {
  activeTab?: string;
  key: string;
  title: string;
  url: string;
}

const mocks = vi.hoisted(() => ({
  activeTab: 'home',
  globalState: undefined as unknown as MockGlobalState,
  navLayout: {
    bottomMenuItems: [] as MockNavItem[],
    topNavItems: [] as MockNavItem[],
  },
  updateSystemStatus: vi.fn(),
}));

vi.mock('@lobehub/ui', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const factories: ((original: typeof importOriginal) => unknown)[] = [
    async (importOriginal) => ({
      ...(await importOriginal<object>()),
      Flexbox: ({
        children,
        gap,
        paddingInline,
      }: {
        children: React.ReactNode;
        gap?: number;
        paddingInline?: number;
      }) => (
        <div
          data-gap={gap}
          data-testid={paddingInline === undefined ? 'sidebar-sections' : 'sidebar-body'}
        >
          {children}
        </div>
      ),
    }),
    async (importOriginal) => ({
      ...(await importOriginal<object>()),
      AccordionRoot: ({
        children,
        value,
        onValueChange,
        style,
      }: {
        children: React.ReactNode;
        onValueChange?: (keys: string[]) => void;
        style?: React.CSSProperties;
        value?: string[];
      }) => (
        <div
          data-expanded-keys={JSON.stringify(value)}
          data-gap={style?.gap}
          data-testid="sidebar-accordion"
        >
          <button aria-label="collapse section" onClick={() => onValueChange?.(['agent'])} />
          {children}
        </div>
      ),
    }),
  ];
  const merged: Record<string, unknown> = { ...actual };
  for (const factory of factories) {
    const part = (await factory(importOriginal)) as Record<string, unknown>;
    for (const [key, value] of Object.entries(part)) if (value !== actual[key]) merged[key] = value;
  }
  return merged;
});

vi.mock('react-router', () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
  useNavigate: () => vi.fn(),
}));

vi.mock('@/features/NavPanel/components/NavItem', () => ({
  default: ({ active, title }: { active?: boolean; title: string }) => (
    <div data-active={active}>{title}</div>
  ),
}));

vi.mock('@/hooks/useActiveTabKey', () => ({
  useActiveTabKey: () => mocks.activeTab,
}));

vi.mock('@/hooks/useNavLayout', () => ({
  useNavLayout: () => mocks.navLayout,
}));

vi.mock('@/utils/navigation', () => ({
  isModifierClick: () => false,
}));

vi.mock('@/features/Home/Recents', () => ({
  default: ({ itemKey }: { itemKey: string }) => <div data-testid={`sidebar-item-${itemKey}`} />,
}));

vi.mock('@/business/client/channel/ChannelList', () => ({
  default: () => <div data-testid="sidebar-channels" />,
}));

vi.mock('@/hooks/useChannelsEnabled', () => ({
  useChannelsEnabled: () => true,
}));

vi.mock('./Agent', () => ({
  default: ({ itemKey }: { itemKey: string }) => <div data-testid={`sidebar-item-${itemKey}`} />,
}));

vi.mock('./Projects', () => ({
  default: ({ itemKey }: { itemKey: string }) => <div data-testid={`sidebar-item-${itemKey}`} />,
}));

vi.mock('./MoreNavItem', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  default: ({ items }: { items: MockNavItem[] }) => (
    <div data-testid="sidebar-more">{items.map((item) => item.title).join(',')}</div>
  ),
}));

vi.mock('./CustomizeSidebarModal', () => ({
  openCustomizeSidebarModal: vi.fn(),
}));

vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (state: MockGlobalState) => unknown) => selector(mocks.globalState),
}));

beforeEach(() => {
  mocks.activeTab = 'home';
  mocks.updateSystemStatus.mockReset();
  mocks.navLayout = {
    bottomMenuItems: [],
    topNavItems: [],
  };
  mocks.globalState = {
    status: {
      // Channels and Generation shown: the user turned them back on after the defaults moved them.
      hiddenSidebarSections: [CHANNELS_HIDDEN_BY_DEFAULT, GENERATION_IN_MORE_BY_DEFAULT],
      sidebarExpandedKeys: ['recents', 'agent'],
      sidebarItems: ['recents', 'agent'],
    },
    updateSystemStatus: mocks.updateSystemStatus,
  };
});

afterEach(() => {
  cleanup();
});

describe('Home sidebar body', () => {
  /** The accordion group that renders `key`'s section. */
  const accordionOf = (key: string) =>
    screen
      .getByTestId(`sidebar-item-${key}`)
      .closest<HTMLElement>('[data-testid="sidebar-accordion"]');

  it('uses persisted sidebar accordion expanded keys', () => {
    mocks.globalState.status.sidebarExpandedKeys = ['agent'];

    render(<Body />);

    expect(accordionOf('agent')).toHaveAttribute('data-expanded-keys', '["agent"]');
  });

  it('persists sidebar accordion expanded changes', () => {
    mocks.globalState.status.sidebarExpandedKeys = ['project', 'agent'];
    mocks.globalState.status.sidebarItems = ['recents', 'project', 'agent'];

    render(<Body />);

    fireEvent.click(
      within(accordionOf('agent')!).getByRole('button', { name: 'collapse section' }),
    );

    expect(mocks.updateSystemStatus).toHaveBeenCalledWith({ sidebarExpandedKeys: ['agent'] });
  });

  it('keeps Recent out of the collapsible accordion', () => {
    mocks.globalState.status.sidebarItems = ['recents', 'project', 'agent'];

    render(<Body />);

    expect(accordionOf('recents')).toBeNull();
    expect(accordionOf('agent')).toContainElement(screen.getByTestId('sidebar-item-project'));
  });

  it('renders items strictly in sidebarItems order as one continuous list', () => {
    mocks.navLayout = {
      bottomMenuItems: [
        { key: 'image', title: 'Image', url: '/image' },
        { key: 'resource', title: 'Resource', url: '/resource' },
      ],
      topNavItems: [
        { key: 'pages', title: 'Pages', url: '/page' },
        { key: 'tasks', title: 'Tasks', url: '/tasks' },
      ],
    };
    mocks.globalState.status.sidebarItems = [
      'pages',
      'recents',
      'agent',
      '__spacer__',
      'image',
      'tasks',
      'resource',
    ];

    render(<Body />);

    const children = Array.from(screen.getByTestId('sidebar-body').children);
    // A saved `__spacer__` no longer pushes the links after it to the bottom.
    expect(children).toHaveLength(6);
    expect(children[0]).toHaveTextContent('Pages');
    expect(children[1]).toContainElement(screen.getByTestId('sidebar-item-agent'));
    expect(children[1]).toContainElement(screen.getByTestId('sidebar-channels'));
    expect(children[2]).toHaveTextContent('Image');
    expect(children[3]).toHaveTextContent('Tasks');
    expect(children[4]).toHaveTextContent('Resource');
    expect(children[5]).toHaveAttribute('data-testid', 'sidebar-more');
  });

  it('keeps a top item dragged below the sections in its new position', () => {
    mocks.navLayout = {
      bottomMenuItems: [{ key: 'image', title: 'Image', url: '/image' }],
      topNavItems: [{ key: 'tasks', title: 'Tasks', url: '/tasks' }],
    };
    // User dragged `tasks` from the top section to sit after `image`.
    mocks.globalState.status.sidebarItems = ['recents', 'agent', '__spacer__', 'image', 'tasks'];

    render(<Body />);

    const children = Array.from(screen.getByTestId('sidebar-body').children);

    expect(children[0]).toContainElement(screen.getByTestId('sidebar-item-agent'));
    expect(children[0]).toContainElement(screen.getByTestId('sidebar-channels'));
    expect(children[1]).toHaveTextContent('Image');
    expect(children[2]).toHaveTextContent('Tasks');
    expect(children[3]).toHaveAttribute('data-testid', 'sidebar-more');
  });

  it('moves hidden nav links into More, placed after the last nav link', () => {
    mocks.navLayout = {
      bottomMenuItems: [
        { key: 'image', title: 'Generation', url: '/image' },
        { key: 'community', title: 'Marketplace', url: '/community' },
      ],
      topNavItems: [{ key: 'tasks', title: 'Tasks', url: '/tasks' }],
    };
    mocks.globalState.status.sidebarItems = ['tasks', 'image', 'community', 'recents', 'agent'];
    mocks.globalState.status.hiddenSidebarSections = [
      CHANNELS_HIDDEN_BY_DEFAULT,
      'image',
      GENERATION_IN_MORE_BY_DEFAULT,
    ];

    render(<Body />);

    const children = Array.from(screen.getByTestId('sidebar-body').children);

    expect(children[0]).toHaveTextContent('Tasks');
    expect(children[1]).toHaveTextContent('Marketplace');
    expect(children[2]).toHaveAttribute('data-testid', 'sidebar-more');
    expect(children[2]).toHaveTextContent('Generation');
    expect(children[3]).toContainElement(screen.getByTestId('sidebar-item-agent'));
    expect(screen.queryByText('Generation', { selector: '[data-active]' })).toBeNull();
  });

  it('moves Generation into More for a layout saved before the move', () => {
    mocks.navLayout.bottomMenuItems = [{ key: 'image', title: 'Generation', url: '/image' }];
    mocks.globalState.status.sidebarItems = ['image', 'recents', 'agent'];
    mocks.globalState.status.hiddenSidebarSections = [CHANNELS_HIDDEN_BY_DEFAULT];

    render(<Body />);

    expect(screen.getByTestId('sidebar-more')).toHaveTextContent('Generation');
    expect(screen.queryByText('Generation', { selector: '[data-active]' })).toBeNull();
  });

  it('shows Skills as a first-level link and adds Memory to More for a layout saved before them', () => {
    mocks.navLayout.bottomMenuItems = [
      { key: 'image', title: 'Generation', url: '/image' },
      { key: 'skills', title: 'Skills', url: '/skills' },
      { activeTab: 'memory', key: 'memories', title: 'Memory', url: '/memory' },
      { key: 'community', title: 'Marketplace', url: '/community' },
    ];
    mocks.globalState.status.sidebarItems = ['image', 'community', 'recents', 'agent'];
    mocks.globalState.status.hiddenSidebarSections = [
      CHANNELS_HIDDEN_BY_DEFAULT,
      'image',
      GENERATION_IN_MORE_BY_DEFAULT,
    ];

    render(<Body />);

    expect(screen.getByTestId('sidebar-more')).toHaveTextContent('Generation,Memory');
    expect(screen.getByText('Skills')).toBeInTheDocument();
    expect(screen.getByText('Marketplace')).toBeInTheDocument();
  });

  it('keeps Channels between adjacent sections in the same spacing group with its own accordion', () => {
    mocks.globalState.status.sidebarItems = ['agent', 'recents'];

    render(<Body />);

    const children = Array.from(screen.getByTestId('sidebar-sections').children);

    expect(children[0]).toContainElement(screen.getByTestId('sidebar-item-agent'));
    expect(children[1]).toHaveAttribute('data-testid', 'sidebar-channels');
    expect(children[2]).toContainElement(screen.getByTestId('sidebar-item-recents'));
  });

  it('leaves collapsed section headers unspaced, like nav rows', () => {
    mocks.globalState.status.sidebarExpandedKeys = [];
    mocks.globalState.status.sidebarItems = ['recents', 'agent', 'channels'];

    render(<Body />);

    // Each expanded section spaces itself (`sectionItemClassName`); a group gap would
    // also push apart collapsed headers.
    expect(screen.getByTestId('sidebar-sections')).not.toHaveAttribute('data-gap');
    for (const accordion of screen.getAllByTestId('sidebar-accordion'))
      expect(accordion).not.toHaveAttribute('data-gap');
  });

  it('places Channels where the saved order puts them', () => {
    mocks.globalState.status.sidebarItems = ['channels', 'recents', 'agent', 'favorites'];

    render(<Body />);

    const children = Array.from(screen.getByTestId('sidebar-sections').children);

    expect(children[0]).toHaveAttribute('data-testid', 'sidebar-channels');
    expect(children[1]).toHaveAttribute('data-testid', 'sidebar-item-recents');
    expect(children[2]).toContainElement(screen.getByTestId('sidebar-item-agent'));
  });

  it('leaves Channels out by default', () => {
    mocks.globalState.status.sidebarItems = ['recents', 'agent', 'channels'];
    mocks.globalState.status.hiddenSidebarSections = [];

    render(<Body />);

    expect(screen.queryByTestId('sidebar-channels')).toBeNull();
    expect(screen.getByTestId('sidebar-item-agent')).toBeInTheDocument();
  });

  it('leaves Channels out once they are hidden', () => {
    mocks.globalState.status.sidebarItems = ['recents', 'agent', 'channels'];
    mocks.globalState.status.hiddenSidebarSections = ['channels'];

    render(<Body />);

    expect(screen.queryByTestId('sidebar-channels')).toBeNull();
    expect(screen.getByTestId('sidebar-item-agent')).toBeInTheDocument();
  });

  it('renders Projects as a collapsible section in the accordion, not a link', () => {
    mocks.navLayout.topNavItems = [
      { activeTab: 'projects', key: 'project', title: 'Projects', url: '/projects' },
    ];
    mocks.globalState.status.sidebarItems = ['recents', 'project', 'agent'];

    render(<Body />);

    expect(accordionOf('project')).toContainElement(screen.getByTestId('sidebar-item-agent'));
    expect(screen.queryByText('Projects')).toBeNull();
  });

  // The section is keyed `project` like the nav link, so hiding it still leaves the page in More.
  it('keeps the project list reachable from More once the section is hidden', () => {
    mocks.navLayout.topNavItems = [
      { activeTab: 'projects', key: 'project', title: 'Projects', url: '/projects' },
    ];
    mocks.globalState.status.sidebarItems = ['recents', 'project', 'agent'];
    mocks.globalState.status.hiddenSidebarSections = ['project'];

    render(<Body />);

    expect(screen.queryByTestId('sidebar-item-project')).toBeNull();
    expect(screen.getByTestId('sidebar-more')).toHaveTextContent('Projects');
  });
});
