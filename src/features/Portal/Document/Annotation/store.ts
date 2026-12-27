import type { DocumentCommentSelectionAnchor } from '@lobechat/types';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

/** A note on a run of a document, waiting to go into the conversation beside it. */
export interface DocumentAnnotation {
  anchor: DocumentCommentSelectionAnchor;
  id: string;
  note: string;
}

/** The note being written: on a new selection, or on an annotation picked in the body. */
export type OpenAnnotation = { anchor: DocumentCommentSelectionAnchor } | { id: string };

interface AnnotationState {
  /** Unsent annotations by document id. */
  annotations: Record<string, DocumentAnnotation[]>;
  open: { documentId: string; target: OpenAnnotation } | null;
}

/** Kept on this device, so closing the panel or a reload does not drop unsent annotations. */
export const useAnnotationStore = create<AnnotationState>()(
  persist((): AnnotationState => ({ annotations: {}, open: null }), {
    name: 'LOBE_DOCUMENT_ANNOTATIONS',
    partialize: (s) => ({ annotations: s.annotations }),
    storage: createJSONStorage(() => localStorage),
  }),
);

const NONE: DocumentAnnotation[] = [];

export const annotationsOf = (documentId: string | undefined) => (s: AnnotationState) =>
  (documentId && s.annotations[documentId]) || NONE;

const write = (
  documentId: string,
  update: (current: DocumentAnnotation[]) => DocumentAnnotation[],
) =>
  useAnnotationStore.setState((s) => {
    const next = update(annotationsOf(documentId)(s));
    const { [documentId]: _, ...rest } = s.annotations;
    return { annotations: next.length > 0 ? { ...rest, [documentId]: next } : rest };
  });

export const annotationActions = {
  close: () => useAnnotationStore.setState({ open: null }),
  open: (documentId: string, target: OpenAnnotation) =>
    useAnnotationStore.setState({ open: { documentId, target } }),
  remove: (documentId: string, ids: string[]) =>
    write(documentId, (current) => current.filter((item) => !ids.includes(item.id))),
  /** Saves the open note. An emptied one is removed: an annotation without a note says nothing. */
  save: (documentId: string, target: OpenAnnotation, text: string) => {
    const note = text.trim();
    if ('anchor' in target) {
      if (note)
        write(documentId, (current) => [
          ...current,
          { anchor: target.anchor, id: crypto.randomUUID(), note },
        ]);
      return;
    }
    if (!note) return annotationActions.remove(documentId, [target.id]);
    write(documentId, (current) =>
      current.map((item) => (item.id === target.id ? { ...item, note } : item)),
    );
  },
};
