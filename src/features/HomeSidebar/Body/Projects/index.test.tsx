import { AccordionRoot } from '@lobehub/ui';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import Projects from './index';

const mocks = vi.hoisted(() => ({
  canManage: true,
  enableProjects: () => true,
  openCreateProjectModal: vi.fn(),
  projects: [] as { id: string; name: string; slug?: string }[] | undefined,
}));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/business/client/hooks/useActiveWorkspaceSlug', () => ({
  useActiveWorkspaceSlug: () => null,
}));
vi.mock('@/hooks/useActiveLocation', () => ({ useActiveLocation: () => ({ pathname: '/' }) }));
vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => vi.fn(),
}));
vi.mock('@/features/Projects/CreateProjectModal', () => ({
  openCreateProjectModal: mocks.openCreateProjectModal,
}));
vi.mock('@/features/Projects/useCanManageProject', () => ({
  useCanManageProject: () => mocks.canManage,
}));
vi.mock('@/store/user/selectors', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  labPreferSelectors: { enableProjects: mocks.enableProjects },
}));
// Only the Projects lab flag is on; other reads (e.g. interface density) fall back to defaults.
vi.mock('@/store/user', () => ({
  useUserStore: (selector: unknown) => (selector === mocks.enableProjects ? true : undefined),
}));
vi.mock('@/store/project', () => ({
  useLoadedProjectList: () => mocks.projects,
  useProjectStore: () => () => ({
    error: undefined,
    isHydrated: true,
    isValidating: false,
    revalidate: vi.fn(),
  }),
}));
vi.mock('@/store/global', () => ({
  useGlobalStore: (selector: (s: unknown) => unknown) =>
    selector({ status: { projectListSortBy: 'manual' }, updateSystemStatus: vi.fn() }),
}));
vi.mock('../useSidebarSectionMenuItems', () => ({ useSidebarSectionMenuItems: () => [] }));
vi.mock('./ProjectItem', () => ({
  default: ({ project }: { project: { name: string } }) => <div>{project.name}</div>,
}));

const renderSection = () =>
  render(
    <AccordionRoot value={['project']}>
      <Projects itemKey={'project'} />
    </AccordionRoot>,
  );

describe('HomeSidebar Projects section', () => {
  beforeEach(() => {
    mocks.canManage = true;
    mocks.projects = [];
    mocks.openCreateProjectModal.mockClear();
  });

  it('offers to create the first project instead of an empty panel', () => {
    renderSection();

    fireEvent.click(screen.getByText('sidebar.emptyAction'));
    expect(mocks.openCreateProjectModal).toHaveBeenCalledTimes(1);
  });

  it('keeps the empty row inert for members who cannot create projects', () => {
    mocks.canManage = false;
    renderSection();

    fireEvent.click(screen.getByText('sidebar.emptyAction'));
    expect(mocks.openCreateProjectModal).not.toHaveBeenCalled();
  });

  it('lists projects without the empty row once there are some', () => {
    mocks.projects = [{ id: 'p1', name: 'LobeHub' }];
    renderSection();

    expect(screen.getByText('LobeHub')).toBeInTheDocument();
    expect(screen.queryByText('sidebar.emptyAction')).toBeNull();
  });
});
