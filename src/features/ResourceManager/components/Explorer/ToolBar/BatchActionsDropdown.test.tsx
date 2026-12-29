import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import BatchActionsDropdown from './BatchActionsDropdown';

const permission = vi.hoisted(() => ({ allowed: true, reason: 'No permission' }));
const library = vi.hoisted(() => ({
  confirmDelete: vi.fn(),
  id: undefined as string | undefined,
  isAgentLibrary: false,
}));

vi.mock('@/features/ResourceLibrary/useLibraryActions', () => ({
  useLibraryActions: () => ({ confirmDelete: library.confirmDelete }),
}));

vi.mock('@/hooks/usePermission', () => ({
  usePermission: () => permission,
}));

vi.mock('@/business/client/hooks/useActiveWorkspaceId', () => ({
  useActiveWorkspaceId: () => undefined,
}));

vi.mock('@/features/ResourceManager/components/KnowledgeBaseListProvider', () => ({
  useKnowledgeBaseListContext: () => [],
}));

vi.mock('@/features/ResourceManager/store', () => ({
  useResourceManagerStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({
      libraryId: library.id,
      listVisibility: undefined,
      resolveSelectedResourceIds: vi.fn(),
      selectAllState: 'none',
    }),
}));

vi.mock('@/store/library', () => ({
  knowledgeBaseSelectors: { isAgentLibrary: () => () => library.isAgentLibrary },
  useKnowledgeBaseStore: (selector: (s: Record<string, unknown>) => unknown) =>
    selector({ addFilesToKnowledgeBase: vi.fn() }),
}));

const getTrigger = () => screen.getByTitle('Batch actions');

describe('BatchActionsDropdown', () => {
  beforeEach(() => {
    permission.allowed = true;
    library.confirmDelete.mockClear();
    library.id = undefined;
    library.isAgentLibrary = false;
  });

  it('opens the batch actions menu when the trigger is clicked', async () => {
    render(<BatchActionsDropdown selectCount={0} onActionClick={vi.fn()} />);

    fireEvent.click(getTrigger());

    expect(await screen.findByText('FileManager.actions.batchChunking')).toBeInTheDocument();
  });

  it('renders a disabled trigger without a menu when editing is not allowed', () => {
    permission.allowed = false;
    render(<BatchActionsDropdown selectCount={0} onActionClick={vi.fn()} />);

    const trigger = getTrigger();
    expect(trigger).toBeDisabled();

    fireEvent.click(trigger);
    expect(screen.queryByText('FileManager.actions.batchChunking')).not.toBeInTheDocument();
  });

  it('deletes the open library through the shared confirmation', async () => {
    library.id = 'kb-1';
    render(<BatchActionsDropdown selectCount={0} onActionClick={vi.fn()} />);

    fireEvent.click(getTrigger());
    fireEvent.click(await screen.findByText('header.actions.deleteLibrary'));

    expect(library.confirmDelete).toHaveBeenCalledOnce();
  });

  it("does not offer to delete an agent's own library", async () => {
    library.id = 'kb-agent';
    library.isAgentLibrary = true;
    render(<BatchActionsDropdown selectCount={0} onActionClick={vi.fn()} />);

    fireEvent.click(getTrigger());

    expect(await screen.findByText('FileManager.actions.batchChunking')).toBeInTheDocument();
    expect(screen.queryByText('header.actions.deleteLibrary')).not.toBeInTheDocument();
  });
});
