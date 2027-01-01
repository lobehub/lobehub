import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import DocumentComments from './DocumentComments';

const locateInBody = vi.hoisted(() => vi.fn());
const state = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock('@/features/PageEditor/DocumentComments/context', () => ({
  useDocumentComments: () => state.current,
}));
vi.mock('@/features/PageEditor/store', () => ({
  usePageEditorStore: (selector: (s: unknown) => unknown) => selector({}),
}));
vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ allowed: true }) }));
vi.mock('@/features/PageEditor/DocumentComments/Composer', () => ({ default: () => null }));
vi.mock('./handoffTarget', () => ({ useHandoffTarget: () => undefined }));
vi.mock('./FloatingCard', () => ({
  default: ({ children }: { children: ReactNode }) => <div data-testid="card">{children}</div>,
}));
vi.mock('./PanelThread', () => ({
  default: ({ root }: { root: { id: string } }) => <div data-testid="thread">{root.id}</div>,
}));

const thread = (id: string, anchored: boolean) => ({
  replyCount: 0,
  root: { id, selectionAnchor: anchored ? { end: 1, quote: 'a', start: 0 } : null },
});
const focusOn = (id: string, scroll = true) => ({
  commentId: id,
  rootCommentId: id,
  scroll,
  token: 1,
});

const setState = (overrides: Record<string, unknown>, matched = true, resolvedAt = 1) => {
  state.current = {
    anchors: {
      bodyElement: null,
      getAnchorMatch: () => (matched ? { end: 1, start: 0 } : null),
      locateInBody,
      orphanedRootIds: new Set(),
      resolvedAt,
      selectedRootId: null,
    },
    documentThreads: {},
    gutterThreads: [],
    listThreads: [],
    ...overrides,
  };
};

describe('DocumentComments', () => {
  beforeEach(() => locateInBody.mockClear());

  it('opens a linked comment at its run once the body has it, and only once', () => {
    const focus = focusOn('root-1');
    setState({ focus }, false);
    const { rerender } = render(<DocumentComments bodyEmpty={false} />);
    expect(locateInBody).not.toHaveBeenCalled();

    setState({ focus }, true, 2);
    rerender(<DocumentComments bodyEmpty />);
    setState({ focus }, true, 3);
    rerender(<DocumentComments bodyEmpty={false} />);
    expect(locateInBody).toHaveBeenCalledExactlyOnceWith('root-1');
  });

  it('does not move the text for a run picked in it', () => {
    setState({ focus: focusOn('root-1', false) });
    render(<DocumentComments bodyEmpty={false} />);
    expect(locateInBody).not.toHaveBeenCalled();
  });

  it('lists a linked comment on the whole document that is on a page not loaded yet', () => {
    setState({
      focus: focusOn('late'),
      listThreads: [thread('first', false)],
      pinnedThread: thread('late', false),
    });
    render(<DocumentComments bodyEmpty={false} />);
    expect(screen.getAllByTestId('thread').map((node) => node.textContent)).toEqual([
      'late',
      'first',
    ]);
  });
});
