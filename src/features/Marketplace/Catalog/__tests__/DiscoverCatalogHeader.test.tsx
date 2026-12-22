import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import DiscoverCatalogHeader from '../DiscoverCatalogHeader';

vi.mock('@/hooks/useConnectorManagePolicy', () => ({
  useConnectorManageable: () => ({ canManage: true, isPending: false }),
}));
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ allowed: true }) }));
vi.mock('@/features/Connectors', () => ({ CustomConnectorModal: () => null }));
vi.mock('@/features/SkillStore/SkillImportModal', () => ({ openSkillImportModal: vi.fn() }));
vi.mock('@/features/Workspace/WorkspaceLink', () => ({
  default: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

const renderHeader = (props: Parameters<typeof DiscoverCatalogHeader>[0]) =>
  render(
    <MemoryRouter>
      <DiscoverCatalogHeader {...props} />
    </MemoryRouter>,
  );

describe('DiscoverCatalogHeader', () => {
  it('offers adding a custom MCP beside the app catalog search', () => {
    renderHeader({ kind: 'app' });

    expect(screen.getByRole('button', { name: 'apps.addMcp' })).toBeInTheDocument();
  });

  it('keeps a category page of the app catalog free of the add button', () => {
    renderHeader({ group: { backTo: '/marketplace/app', title: 'Productivity' }, kind: 'app' });

    expect(screen.queryByRole('button', { name: 'apps.addMcp' })).not.toBeInTheDocument();
  });
});
