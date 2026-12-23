import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import DiscoverCatalogHeader from '../DiscoverCatalogHeader';

const manageable = vi.hoisted(() => ({ canManage: true, isPending: false }));
const connectorModal = vi.hoisted(() => vi.fn(() => null));

// Render menu items inline so the test can press them without a portal.
vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  DropdownMenu: ({
    children,
    items,
  }: {
    children: ReactNode;
    items: { key: string; label: string; onClick: () => void }[];
  }) => (
    <div>
      {children}
      {items.map((item) => (
        <button key={item.key} role={'menuitem'} onClick={item.onClick}>
          {item.label}
        </button>
      ))}
    </div>
  ),
}));

vi.mock('@/hooks/useConnectorManagePolicy', () => ({
  useConnectorManageable: () => manageable,
}));
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ allowed: true }) }));
vi.mock('@/features/Connectors', () => ({ CustomConnectorModal: connectorModal }));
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
  it('offers adding an MCP server from an Add menu beside the app catalog search', () => {
    renderHeader({ kind: 'app' });

    expect(screen.getByRole('button', { name: 'apps.add' })).toBeEnabled();
    fireEvent.click(screen.getByRole('menuitem', { name: 'apps.addMcpServer' }));

    expect(connectorModal).toHaveBeenCalled();
  });

  it('disables the Add button without its menu when the member cannot manage connectors', () => {
    manageable.canManage = false;
    renderHeader({ kind: 'app' });
    manageable.canManage = true;

    expect(screen.getByRole('button', { name: 'apps.add' })).toBeDisabled();
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
  });

  it('keeps a category page of the app catalog free of the add button', () => {
    renderHeader({ group: { backTo: '/marketplace/app', title: 'Productivity' }, kind: 'app' });

    expect(screen.queryByRole('button', { name: 'apps.add' })).not.toBeInTheDocument();
  });
});
