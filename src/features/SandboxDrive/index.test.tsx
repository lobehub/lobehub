import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';

import DriveSettings from './index';

const entitlement = vi.hoisted(() => ({ value: {} as any }));

vi.mock('@/hooks/useSandboxDriveEntitlement', () => ({
  useSandboxDriveEntitlement: () => entitlement.value,
}));
vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => null,
}));
vi.mock('@/business/client/features/SandboxStorageUpsell', () => ({
  SandboxStorageUpgradeGuide: () => null,
}));
vi.mock('./DriveExplorer', () => ({
  default: ({ readOnly }: { readOnly?: boolean }) => (
    <div>{readOnly ? 'read-only explorer' : 'writable explorer'}</div>
  ),
}));
vi.mock('./DriveUsage', () => ({ default: () => null }));

describe('DriveSettings', () => {
  it('lets a former subscriber export an existing drive after the deadline', () => {
    entitlement.value = { entitled: false, migration: { drives: ['personal'], readOnly: true } };
    render(
      <MemoryRouter>
        <DriveSettings />
      </MemoryRouter>,
    );
    expect(screen.getByText('read-only explorer')).toBeInTheDocument();
    expect(screen.getByRole('link')).toHaveAttribute('href', '/settings/devices');
  });

  it('keeps the explorer closed for an account without a captured drive', () => {
    entitlement.value = { entitled: false, migration: { drives: [], readOnly: false } };
    render(
      <MemoryRouter>
        <DriveSettings />
      </MemoryRouter>,
    );
    expect(screen.queryByText('writable explorer')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('should offer a retry, not an endless spinner, when the entitlement cannot be read', () => {
    const retry = vi.fn();
    entitlement.value = { entitled: undefined, error: new Error('offline'), retry };
    render(
      <MemoryRouter>
        <DriveSettings />
      </MemoryRouter>,
    );

    expect(screen.getByText('drive.loadFailed')).toBeInTheDocument();
    fireEvent.click(screen.getByText('retry'));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
