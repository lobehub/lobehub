import { type EditorContentState } from './initialState';
import { createInitialEditorContentState } from './initialState';

// A long page's body is a multi-megabyte tree. The reducer only copies the
// document records it changes and never walks a body: immer would, even without
// auto-freeze, to look for nested drafts in every newly assigned value — tens of
// milliseconds per dispatch on such a page. Stored bodies are never mutated: the
// editor clones whatever it loads.

// ============ Action Types ============

type AddDocumentAction = {
  id: string;
  type: 'addDocument';
  value: Partial<EditorContentState> & { sourceType: EditorContentState['sourceType'] };
};

type UpdateDocumentAction = {
  id: string;
  type: 'updateDocument';
  value: Partial<EditorContentState>;
};

type DeleteDocumentAction = {
  id: string;
  type: 'deleteDocument';
};

export type DocumentDispatch = AddDocumentAction | UpdateDocumentAction | DeleteDocumentAction;

// ============ Comparison ============

const isSameDocument = (a: EditorContentState, b: EditorContentState): boolean => {
  if (a === b) return true;
  const keys = Object.keys(a) as (keyof EditorContentState)[];
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => key in b && a[key] === b[key]);
};

/**
 * Whether a dispatch left the document map as it was, comparing each
 * document's fields by reference. It never walks a body: `editorData` of a
 * long page is a multi-megabyte tree, and a body read again from the editor is
 * a new object even when nothing in it changed.
 */
export const isSameDocumentMap = (
  a: Record<string, EditorContentState>,
  b: Record<string, EditorContentState>,
): boolean => {
  if (a === b) return true;
  const ids = Object.keys(a);
  if (ids.length !== Object.keys(b).length) return false;
  return ids.every((id) => {
    const next = b[id];
    return next !== undefined && isSameDocument(a[id], next);
  });
};

// ============ Reducer ============

export const documentReducer = (
  state: Record<string, EditorContentState> = {},
  payload: DocumentDispatch,
): Record<string, EditorContentState> => {
  switch (payload.type) {
    case 'addDocument': {
      const { id, value } = payload;
      const existingDoc = state[id];

      // Create new document state, merging with existing if present
      return {
        ...state,
        [id]: existingDoc
          ? { ...existingDoc, ...value }
          : createInitialEditorContentState(value.sourceType, value),
      };
    }

    case 'updateDocument': {
      const { id, value } = payload;
      const currentDoc = state[id];
      if (!currentDoc) return state;

      const changed = (Object.keys(value) as (keyof EditorContentState)[]).some(
        (key) => !(key in currentDoc) || currentDoc[key] !== value[key],
      );
      if (!changed) return state;

      return { ...state, [id]: { ...currentDoc, ...value } };
    }

    case 'deleteDocument': {
      if (!(payload.id in state)) return state;
      const { [payload.id]: _removed, ...rest } = state;
      return rest;
    }

    default: {
      return state;
    }
  }
};
