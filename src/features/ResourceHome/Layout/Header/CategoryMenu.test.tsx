/**
 * @vitest-environment happy-dom
 */
import { render, screen } from '@testing-library/react';
import { FileIcon } from 'lucide-react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import WorksTypeTabs from '@/features/WorkGallery/WorksTypeTabs';

import CategoryMenu from './CategoryMenu';

const mocks = vi.hoisted(() => ({ categories: [] as unknown[], pathname: '/resource' }));

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/business/client/features/ResourceCategories', () => ({
  useBusinessResourceCategories: () => mocks.categories,
}));
vi.mock('@/features/Artboard', () => ({ useArtboardFeature: () => ({ enabled: false }) }));
vi.mock('@/features/Artboard/useArtboardFeature', () => ({
  useArtboardFeature: () => ({ enabled: false }),
}));
vi.mock('@/features/NavPanel/components/NavItem', () => ({
  default: ({ active, title }: { active: boolean; title: string }) => (
    <span aria-current={active}>{title}</span>
  ),
}));
vi.mock('@/features/ResourceManager/store', () => ({ useResourceManagerStore: () => vi.fn() }));
vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => vi.fn(),
}));
vi.mock('@/hooks/useActiveLocation', () => ({
  useActiveLocation: () => ({ pathname: mocks.pathname }),
}));

const category = (key: string, section?: boolean) => ({
  icon: FileIcon,
  key,
  section,
  titleKey: key,
  url: `/resource/${key}`,
});

const active = () =>
  screen
    .getAllByText(/./)
    .filter((node) => node.getAttribute('aria-current') === 'true')
    .map((node) => node.textContent);

const renderBoth = () =>
  render(
    <MemoryRouter>
      <CategoryMenu />
      <div data-testid={'tabs'}>
        <WorksTypeTabs activeKey={'all'} />
      </div>
    </MemoryRouter>,
  );

describe('business resource categories', () => {
  beforeEach(() => {
    mocks.categories = [category('sites'), category('reports', true)];
  });

  it('puts a section in the sidebar and any other category in the Works tabs', () => {
    renderBoth();
    const tabs = screen.getByTestId('tabs');
    expect(tabs.textContent).toContain('sites');
    expect(tabs.textContent).not.toContain('reports');
    expect(screen.getByText('reports').closest('a')?.getAttribute('href')).toBe(
      '/resource/reports',
    );
  });

  it.each([
    ['/resource/reports/1', 'reports'],
    ['/resource/sites', 'docs.section.works'],
  ])('marks %s as %s', (pathname, title) => {
    mocks.pathname = pathname;
    renderBoth();
    expect(active()).toEqual([title]);
  });
});
