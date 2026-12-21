import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import MemorySubNav from './MemorySubNav';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/features/SelfLearning/SurfaceGate/useSelfLearningSurface', () => ({
  useSelfLearningSurface: () => ({ enabled: false }),
}));
vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => vi.fn(),
}));
vi.mock('@/features/NavPanel/components/NavItem', () => ({
  default: ({ active, title }: { active?: boolean; title: string }) => (
    <span data-active={active ? 'true' : 'false'}>{title}</span>
  ),
}));

const renderNav = (activeSection?: string) =>
  render(
    <MemoryRouter>
      <MemorySubNav activeSection={activeSection} />
    </MemoryRouter>,
  );

describe('MemorySubNav', () => {
  it('keeps the memory settings form reachable from the sidebar', () => {
    renderNav();
    const settings = screen.getByText('tab.settings').closest('a');
    expect(settings?.getAttribute('href')).toBe('/settings/memory');
    expect(screen.getByText('tab.overview').closest('a')?.getAttribute('href')).toBe(
      '/settings/memory/overview',
    );
  });

  it('marks the settings entry active on the bare memory page', () => {
    renderNav('settings');
    expect(screen.getByText('tab.settings').dataset.active).toBe('true');
    expect(screen.getByText('tab.overview').dataset.active).toBe('false');
  });
});
