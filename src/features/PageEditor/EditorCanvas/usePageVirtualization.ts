import { shouldVirtualize } from '@lobehub/editor';
import { useState } from 'react';

import { useDocumentStore } from '@/store/document';
import { serverConfigSelectors, useServerConfigStore } from '@/store/serverConfig';

interface Decision {
  documentId: string;
  value: boolean;
}

/**
 * Whether the page body renders virtualized. Decided once per document, from the
 * body as first loaded: switching the surface later would remount every block, so
 * a page that grows or shrinks past the threshold keeps its surface until reopened.
 * Long pages virtualize only behind the `large_document` flag.
 */
export const usePageVirtualization = (documentId: string | undefined): boolean => {
  const enabled = useServerConfigStore(serverConfigSelectors.enableLargeDocument);
  const [decided, setDecided] = useState<Decision>();
  const current = decided?.documentId === documentId ? decided : undefined;

  // Read only until decided: the selector then stops walking the body on every change.
  const loaded = useDocumentStore((s) => {
    if (!enabled || current || !documentId) return;
    const doc = s.documents[documentId];
    if (!doc) return;
    return shouldVirtualize(doc.editorData);
  });

  if (!enabled) return false;
  if (current) return current.value;
  if (!documentId || loaded === undefined) return false;

  setDecided({ documentId, value: loaded });
  return loaded;
};
