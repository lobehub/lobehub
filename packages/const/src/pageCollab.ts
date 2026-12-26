/** The CRDT a page's collaboration room runs on. */
export type PageCollabCrdt = 'loro' | 'yjs';

/**
 * `documents.metadata` key set once a page moved to its Loro room. Page rooms are
 * created on Loro; a page without it may still have a Yjs room from a client
 * released before Loro, which is projected and dropped when the page moves.
 * Server-owned: a save that sends stale metadata keeps the stored value.
 */
export const PAGE_COLLAB_CRDT_METADATA_KEY = 'collabCrdt';

/** The CRDT a page's room runs on, from its stored metadata. */
export const pageCollabCrdtOf = (metadata: unknown): PageCollabCrdt => {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return 'yjs';
  return (metadata as Record<string, unknown>)[PAGE_COLLAB_CRDT_METADATA_KEY] === 'loro'
    ? 'loro'
    : 'yjs';
};
