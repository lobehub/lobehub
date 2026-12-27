/**
 * Until 2026-12 an update's change type was written into the note itself
 * (`generalize: …`), once per write of the operation, joined by ` · `. It is an
 * internal classification, so it is dropped from those notes when they are read;
 * newer versions keep it in `origin.changeType`.
 */
const CHANGE_TYPE_PREFIX = /(^| · )(?:generalize|example|correct): /g;

/** A version's note as people read it. */
export const toReadableVersionNote = (note: string | null): string | null =>
  note && note.replaceAll(CHANGE_TYPE_PREFIX, '$1');
