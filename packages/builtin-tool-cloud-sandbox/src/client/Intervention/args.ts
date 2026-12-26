/**
 * Approval cards render tool-call args as they stream in, and a model may omit
 * a field entirely, so any argument here can still be missing.
 */

const WRITE_FILE_PREVIEW_LIMIT = 500;

/** The approval card's preview of a file write, cut to its first 500 characters. */
export const getWriteFilePreview = (content: unknown): string => {
  if (typeof content !== 'string') return '';

  return content.length > WRITE_FILE_PREVIEW_LIMIT
    ? content.slice(0, WRITE_FILE_PREVIEW_LIMIT) + '\n...(truncated)'
    : content;
};

/** A list argument as an array: empty until it has streamed in. */
export const toArgList = <T>(value: T[] | null | undefined): T[] =>
  Array.isArray(value) ? value : [];
