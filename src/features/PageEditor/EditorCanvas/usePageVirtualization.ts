import { shouldVirtualize } from '@lobehub/editor';
import { useMemo, useState } from 'react';

import { useDocumentStore } from '@/store/document';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

import { usePageEditorStore } from '../store';

interface Decision {
  documentId: string;
  /** No later row may change it: it virtualizes already, or the page was edited here. */
  settled?: boolean;
  value: boolean;
}

/**
 * Whether the page body renders virtualized. Decided from the body as first loaded:
 * switching the surface later would remount every block, so a page that grows or
 * shrinks past the threshold while open keeps its surface until reopened.
 *
 * One exception. The first body can be the row this browser persisted on an
 * earlier visit, and a page that grew since (in a room, or on another device)
 * opens short from it. When the server row that follows shows a long body, the
 * page moves to the virtualized surface once: the body is being replaced by that
 * row anyway. Never after the page was edited here, where a remount would drop
 * the caret, and never back to the standard surface.
 *
 * Long pages virtualize only behind the `large_document` flag.
 */
export const usePageVirtualization = (documentId: string | undefined): boolean => {
  const enabled = useServerConfigStore(serverConfigSelectors.enableLargeDocument);
  const [decided, setDecided] = useState<Decision>();
  const current = decided?.documentId === documentId ? decided : undefined;
  const open = !!current && !current.settled && !!documentId;

  // Read only until decided: the selector then stops walking the body on every change.
  const loaded = useDocumentStore((s) => {
    if (!enabled || current || !documentId) return;
    const doc = s.documents[documentId];
    if (!doc) return;
    return shouldVirtualize(doc.editorData);
  });

  // While the decision is open, the server row and whether the page was edited.
  // A typed body is never read here: only a row the server confirms can move it.
  const serverBody = useDocumentStore((s) =>
    open ? s.documentDetailMap[documentId!]?.document?.editorData : undefined,
  );
  const dirty = useDocumentStore((s) => open && !!s.documents[documentId!]?.isDirty);
  const editedInRoom = usePageEditorStore((s) => open && !!s.collab?.edited);
  const serverLong = useMemo(
    () =>
      serverBody !== undefined &&
      shouldVirtualize(serverBody as Parameters<typeof shouldVirtualize>[0]),
    [serverBody],
  );

  if (!enabled) return false;
  if (current) {
    if (!open) return current.value;
    if (dirty || editedInRoom) {
      setDecided({ ...current, settled: true });
      return current.value;
    }
    if (serverLong) {
      setDecided({ documentId: current.documentId, settled: true, value: true });
      return true;
    }
    return current.value;
  }
  if (!documentId || loaded === undefined) return false;

  setDecided({ documentId, settled: loaded, value: loaded });
  return loaded;
};
