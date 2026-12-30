import { type Store } from './action';

export const selectors = {
  documentId: (s: Store) => s.documentId,
  editor: (s: Store) => s.editor,
  emoji: (s: Store) => s.emoji,
  rightPanelMode: (s: Store) => s.rightPanelMode,
  /**
   * The page shows the room's body instead of the stored one. Until the room's body
   * reached the editor the stored body stays, also when the room failed meanwhile:
   * the room's editor is empty then.
   */
  roomBodyShown: (s: Store) => !!s.collab?.bodyReady,
  /** The page edits through a room that is not live: connecting, offline or failed. */
  roomNotSynced: (s: Store) => !!s.collab && s.collab.status !== 'synced',
  title: (s: Store) => s.title,
};
