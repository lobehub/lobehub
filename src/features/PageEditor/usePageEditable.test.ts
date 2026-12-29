import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { usePageEditable } from './usePageEditable';

const editorState = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const lock = vi.hoisted(() => ({ lockedByOther: false }));

vi.mock('./store', () => ({
  usePageEditorStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector(editorState.value),
}));

vi.mock('./usePageLockedByOther', () => ({ usePageLockedByOther: () => lock.lockedByOther }));

vi.mock('@/hooks/usePermission', () => ({ usePermission: () => ({ allowed: true }) }));

vi.mock('@/features/ResourcePermission/useResourceAccess', () => ({
  useResourceAccess: () => ({ canEditResource: true }),
}));

describe('usePageEditable in a collaboration room', () => {
  beforeEach(() => {
    lock.lockedByOther = false;
    editorState.value = {
      collab: { access: 'edit', pending: 0, status: 'synced' },
      documentId: 'doc_1',
      isWorkspacePage: true,
    };
  });

  it('lets an editor type once the room synced', () => {
    expect(renderHook(() => usePageEditable()).result.current).toBe(true);
  });

  it('turns the page read-only while the room blocks it', () => {
    editorState.value = {
      ...editorState.value,
      collab: { access: 'edit', blocked: 'too_large', pending: 0, status: 'synced' },
    };

    expect(renderHook(() => usePageEditable()).result.current).toBe(false);
  });

  // The room stores what it holds and closes: typing then would land in a closed room.
  it('turns the page read-only while it leaves the room it outgrew', () => {
    editorState.value = {
      ...editorState.value,
      collab: { access: 'edit', leavingRoom: true, pending: 0, status: 'synced' },
    };

    expect(renderHook(() => usePageEditable()).result.current).toBe(false);
  });

  // The room refuses every edit past the size limit; typing would only be rolled back.
  it('turns the page read-only while the room is blocked by the size limit', () => {
    editorState.value = {
      ...editorState.value,
      collab: { access: 'edit', pending: 0, sizeBlocked: true, status: 'synced' },
    };

    expect(renderHook(() => usePageEditable()).result.current).toBe(false);
  });

  it('turns the page read-only while someone editing outside the room holds the lock', () => {
    lock.lockedByOther = true;

    expect(renderHook(() => usePageEditable()).result.current).toBe(false);
  });

  it('stays read-only until the lock check settles', () => {
    editorState.value = { ...editorState.value, isLockPending: true };

    expect(renderHook(() => usePageEditable()).result.current).toBe(false);
  });

  it('stays read-only while the page is open for reading', () => {
    editorState.value = { ...editorState.value, reading: true };

    expect(renderHook(() => usePageEditable()).result.current).toBe(false);
  });
});

describe('usePageEditable without a collaboration room', () => {
  it.each([
    [undefined, true],
    [true, false],
  ])('reading %s -> editable %s', (reading, editable) => {
    lock.lockedByOther = false;
    editorState.value = { documentId: 'doc_1', reading };

    expect(renderHook(() => usePageEditable()).result.current).toBe(editable);
  });
});
