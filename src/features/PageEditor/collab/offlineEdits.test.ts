import { createHeadlessEditor } from '@lobehub/editor/headless';
import { LoroPlugin } from '@lobehub/editor/loro';
import { LoroDoc } from 'loro-crdt';
import { describe, expect, it } from 'vitest';

import { keepOfflineEdits, restoreOfflineEdits, takeOfflineEdits } from './offlineEdits';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

// A page bound to a room doc, without a transport: the binding writes into `doc`.
const pageOn = async (doc: LoroDoc, markdown?: string) => {
  const editor = createHeadlessEditor({
    additionalPlugins: [[LoroPlugin as any, { doc, id: 'page', undo: false }]],
  });
  if (markdown) editor.hydrateMarkdown(markdown, { keepId: true });
  await settle();
  return editor;
};

describe('offline edits across a room that re-seeded under a new epoch', () => {
  it('re-applies what this member typed onto the new room', async () => {
    // The room as it was: seeded from the stored page.
    const stored = 'para one\n\npara two\n';
    const oldRoom = new LoroDoc();
    (await pageOn(oldRoom, stored)).destroy();

    // Offline in the old epoch: typed, never acked.
    const offlineDoc = LoroDoc.fromSnapshot(oldRoom.export({ mode: 'snapshot' }));
    const offline = await pageOn(offlineDoc);
    offline.hydrateMarkdown('para one\n\npara two typed offline\n');
    keepOfflineEdits('doc_1', offline.kernel as any, 1);
    offline.destroy();

    // Three quiet days later the room starts over from the stored page.
    const newRoom = new LoroDoc();
    (await pageOn(newRoom, stored)).destroy();
    const rejoined = await pageOn(LoroDoc.fromSnapshot(newRoom.export({ mode: 'snapshot' })));

    const snapshot = takeOfflineEdits('doc_1');
    expect(snapshot).toBeDefined();
    expect(takeOfflineEdits('doc_1')).toBeUndefined();
    expect(restoreOfflineEdits(rejoined.kernel as any, snapshot!)).toBe(true);

    expect(rejoined.export().markdown).toBe('para one\n\npara two typed offline\n');
    rejoined.destroy();
  });

  it('keeps nothing when nothing was pending', async () => {
    const page = await pageOn(new LoroDoc(), 'para\n');
    keepOfflineEdits('doc_2', page.kernel as any, 0);
    page.destroy();

    expect(takeOfflineEdits('doc_2')).toBeUndefined();
  });
});
