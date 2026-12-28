import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import CollabBlockedBanner from './CollabBlockedBanner';
import { markRoomTooLarge, resetRoomFallbacks } from './roomFallback';

const editorState = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const flags = vi.hoisted(() => ({ largeDocument: false }));

vi.mock('../store', () => ({
  usePageEditorStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector(editorState.value),
  useStoreApi: () => ({ getState: () => editorState.value, setState: vi.fn() }),
}));

vi.mock('@/store/serverConfig', () => ({
  useServerConfigStore: (selector: (state: typeof flags) => unknown) => selector(flags),
}));

vi.mock('@/store/serverConfig/selectors', () => ({
  serverConfigSelectors: { enableLargeDocument: (s: typeof flags) => s.largeDocument },
}));

describe('CollabBlockedBanner', () => {
  beforeEach(() => {
    resetRoomFallbacks();
    flags.largeDocument = false;
    editorState.value = {
      collab: { access: 'edit', pending: 0, status: 'synced' },
      documentId: 'doc_1',
    };
  });

  it('tells the writer a page too large for its room is edited by one member at a time', () => {
    markRoomTooLarge('doc_1');
    editorState.value = { documentId: 'doc_1' };

    render(<CollabBlockedBanner />);

    expect(screen.getByText('pageEditor.collab.singleWriter.title')).toBeInTheDocument();
    expect(screen.getByText('pageEditor.collab.singleWriter.description')).toBeInTheDocument();
  });

  it('renders nothing while the room accepts edits', () => {
    const { container } = render(<CollabBlockedBanner />);

    expect(container).toBeEmptyDOMElement();
  });

  it('tells the reader a page at its size cap is read-only', () => {
    editorState.value = {
      collab: { access: 'edit', blocked: 'too_large', pending: 0, status: 'synced' },
    };

    render(<CollabBlockedBanner />);

    expect(screen.getByText('pageEditor.collab.tooLarge.title')).toBeInTheDocument();
    expect(screen.getByText('pageEditor.collab.tooLarge.description')).toBeInTheDocument();
  });

  it('tells the reader the page was deleted', () => {
    editorState.value = {
      collab: { access: 'edit', blocked: 'deleted', pending: 0, status: 'connecting' },
    };

    render(<CollabBlockedBanner />);

    expect(screen.getByText('pageEditor.collab.deleted.title')).toBeInTheDocument();
  });

  it('warns the reader a page close to its size cap is almost full, while it stays editable', () => {
    editorState.value = {
      collab: { access: 'edit', capacity: 'near_full', pending: 0, status: 'synced' },
    };

    render(<CollabBlockedBanner />);

    expect(screen.getByText('pageEditor.collab.nearFull.title')).toBeInTheDocument();
    expect(screen.getByText('pageEditor.collab.nearFull.description')).toBeInTheDocument();
  });

  it('shows only the read-only notice once a nearly full page is blocked', () => {
    editorState.value = {
      collab: {
        access: 'edit',
        blocked: 'too_large',
        capacity: 'near_full',
        pending: 0,
        status: 'synced',
      },
    };

    render(<CollabBlockedBanner />);

    expect(screen.getByText('pageEditor.collab.tooLarge.title')).toBeInTheDocument();
    expect(screen.queryByText('pageEditor.collab.nearFull.title')).not.toBeInTheDocument();
  });

  // The page leaves a room it outgrew on its own: one member edits it at a time.
  it('tells the writer a page leaving the room it outgrew goes on alone', () => {
    editorState.value = {
      collab: { access: 'edit', leavingRoom: true, pending: 0, status: 'synced' },
      documentId: 'doc_1',
    };

    render(<CollabBlockedBanner />);

    expect(screen.getByText('pageEditor.collab.singleWriter.title')).toBeInTheDocument();
  });

  it('offers to leave a full room again when leaving it on its own failed', () => {
    flags.largeDocument = true;
    editorState.value = {
      collab: { access: 'edit', blocked: 'too_large', pending: 0, status: 'synced' },
      documentId: 'doc_1',
    };

    render(<CollabBlockedBanner />);

    expect(screen.getByText('pageEditor.collab.tooLarge.leaveTitle')).toBeInTheDocument();
    expect(screen.getByText('pageEditor.collab.tooLarge.leaveDescription')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'pageEditor.collab.tooLarge.leaveRoom' }),
    ).toBeInTheDocument();
  });
});
