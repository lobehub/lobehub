import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

import CleanupEntryButton from './CleanupEntryButton';

vi.mock('@/features/Workspace/useWorkspaceAwareNavigate', () => ({
  useWorkspaceAwareNavigate: () => vi.fn(),
}));

// The global test Button drops `variant`; this one shows what the component passes.
vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  Button: ({ children, variant }: { children?: ReactNode; variant?: string }) => (
    <button data-variant={variant}>{children}</button>
  ),
}));

const variantOf = () => screen.getByRole('button').dataset.variant;

describe('CleanupEntryButton', () => {
  it('is a primary button by default', () => {
    render(<CleanupEntryButton />);
    expect(variantOf()).toBe('primary');
  });

  // lobehub-cloud's storage cell still passes the old prop.
  it('maps the deprecated type="default" to the outline variant', () => {
    render(<CleanupEntryButton type={'default'} />);
    expect(variantOf()).toBe('outline');
  });

  it('takes a variant', () => {
    render(<CleanupEntryButton variant={'ghost'} />);
    expect(variantOf()).toBe('ghost');
  });
});
