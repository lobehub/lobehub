/** Extensions for the types a generic fallback name can name with confidence. */
const EXTENSION_BY_MIME: Record<string, string> = {
  'application/json': 'json',
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/svg+xml': 'svg',
  'image/webp': 'webp',
  'text/csv': 'csv',
  'text/html': 'html',
  'text/markdown': 'md',
  'text/plain': 'txt',
  'video/mp4': 'mp4',
};

const MEDIA_BASES = new Set(['audio', 'image', 'video']);

interface FileRecordNameSource {
  fileType?: string | null;
  metadata?: unknown;
  name?: string | null;
}

/**
 * The display name a `files` row is written with. `files.name` is NOT NULL, and a
 * background writer that lost the name (an unvalidated tool argument, an ingest
 * that knows only the bytes) must not lose the file over it: use the
 * `metadata.filename` the writer recorded, else a generic name from the type
 * (`image.png`, `file.pdf`, `file`).
 *
 * Returns `undefined` when the caller already gave a name, so it is kept as is.
 */
export const resolveMissingFileRecordName = ({
  fileType,
  metadata,
  name,
}: FileRecordNameSource): string | undefined => {
  if (typeof name === 'string') return undefined;

  const recorded = (metadata as { filename?: unknown } | null | undefined)?.filename;
  if (typeof recorded === 'string' && recorded.trim()) return recorded.trim();

  const mime = fileType?.split(';')[0]?.trim().toLowerCase() ?? '';
  const base = MEDIA_BASES.has(mime.split('/')[0] ?? '') ? mime.split('/')[0] : 'file';
  const extension = EXTENSION_BY_MIME[mime];

  return extension ? `${base}.${extension}` : base;
};
