import { beforeEach, describe, expect, it, vi } from 'vitest';

import { restoreOfflineEditsToStoredBody } from './restoreToStoredBody';

const { markDirty, performSave } = vi.hoisted(() => ({
  markDirty: vi.fn(),
  performSave: vi.fn(async () => {}),
}));

vi.mock('@/store/document', () => ({
  useDocumentStore: { getState: () => ({ markDirty, performSave }) },
}));

const snapshot = { root: { children: [], type: 'root' } };

describe('restoreOfflineEditsToStoredBody', () => {
  beforeEach(() => vi.clearAllMocks());

  // Refused while it rejoined, the page went on alone: what was typed offline
  // lands on the stored body and saves like any edit, under the edit lock.
  it('puts the kept page in the editor and saves it', () => {
    const editor = { setDocument: vi.fn() };

    expect(restoreOfflineEditsToStoredBody('doc_1', editor, snapshot)).toBe(true);

    expect(editor.setDocument).toHaveBeenCalledWith('json', JSON.stringify(snapshot), {
      keepId: true,
    });
    expect(markDirty).toHaveBeenCalledWith('doc_1');
    expect(performSave).toHaveBeenCalledWith('doc_1');
  });

  it('does nothing without an editor', () => {
    expect(restoreOfflineEditsToStoredBody('doc_1', undefined, snapshot)).toBe(false);
    expect(performSave).not.toHaveBeenCalled();
  });
});
