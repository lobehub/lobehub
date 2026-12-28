/**
 * An update's change type is written into its note (`generalize: …`), once per
 * write of the operation, joined by ` · `. It helps the next run, not people.
 */
const CHANGE_TYPE_PREFIX = /(^| · )(?:generalize|example|correct): /g;

/** The note of a version without a summary, as the version history shows it. */
export const toReadableVersionNote = (note: string | null): string | null =>
  note && note.replaceAll(CHANGE_TYPE_PREFIX, '$1');
