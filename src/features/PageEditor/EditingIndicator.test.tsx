import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import EditingIndicator from './EditingIndicator';

const mockPage: { current: Record<string, unknown> } = { current: {} };
const lock = vi.hoisted(() => ({ lockedByOther: false }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('./store', () => ({
  usePageEditorStore: (selector: any) => selector(mockPage.current),
}));

vi.mock('@/store/document', () => ({
  useDocumentStore: (selector: any) => selector({}),
}));

vi.mock('@/store/document/slices/editor', () => ({
  editorSelectors: {
    isAgentEditing: () => () => true,
    saveBlockedByLock: () => () => false,
  },
}));

vi.mock('@/business/client/hooks/useAuthorInfo', () => ({ useAuthorInfo: () => undefined }));
vi.mock('./usePageLockedByOther', () => ({ usePageLockedByOther: () => lock.lockedByOther }));
vi.mock('./usePageLockedBySelf', () => ({ usePageLockedBySelf: () => false }));

describe('EditingIndicator while the agent edits', () => {
  beforeEach(() => {
    lock.lockedByOther = false;
    mockPage.current = { documentId: 'doc-1', isWorkspacePage: true };
  });

  it('says the agent is editing on a page without a live room', () => {
    render(<EditingIndicator />);

    expect(screen.getByText('pageEditor.agentEditing')).toBeInTheDocument();
  });

  it('leaves the agent to the presence stack in a live room', () => {
    mockPage.current = { ...mockPage.current, collab: { status: 'synced' } };

    render(<EditingIndicator />);

    expect(screen.queryByText('pageEditor.agentEditing')).not.toBeInTheDocument();
  });

  it('says who is editing when someone outside the room holds the lock', () => {
    lock.lockedByOther = true;
    mockPage.current = {
      ...mockPage.current,
      collab: { status: 'synced' },
      lockHolderId: 'user-2',
    };

    render(<EditingIndicator />);

    expect(screen.getByText('pageEditor.editMode.lockedBySomeone')).toBeInTheDocument();
  });
});

describe('EditingIndicator for a room page', () => {
  beforeEach(() => {
    lock.lockedByOther = false;
    mockPage.current = { documentId: 'doc-1', isWorkspacePage: true };
  });

  it('says the room is connecting', () => {
    mockPage.current = { ...mockPage.current, collab: { status: 'connecting' } };

    render(<EditingIndicator />);

    expect(screen.getByText('pageEditor.collab.status.connecting')).toBeInTheDocument();
  });

  // The page banner says why (too large, deleted); the room will not sync it.
  it('stops saying "connecting" once the room refused the page', () => {
    mockPage.current = {
      ...mockPage.current,
      collab: { blocked: 'too_large', status: 'connecting' },
    };

    render(<EditingIndicator />);

    expect(screen.queryByText('pageEditor.collab.status.connecting')).not.toBeInTheDocument();
  });
});
