/** What a document reference is compared against. */
export interface ReferencedDocument {
  documentId?: string;
  filename?: string | null;
  id: string;
  title?: string | null;
}

const UUID_ANYWHERE = /[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/gi;
const BACKING_ID_ANYWHERE = /docs_[\da-z]+/gi;
/** Agent document links carry the backing id without its prefix, see `buildAgentDocumentUrl`. */
const DOCUMENT_URL = /\/docs\/(?:docs_)?([\da-z]+)/i;

const only = (matches: RegExpMatchArray | null) => {
  const unique = [...new Set(matches ?? [])];
  return unique.length === 1 ? unique[0] : undefined;
};

/**
 * The id inside what a model sends as one: quoted, wrapped in a tag or a sentence, or as the
 * document's link. A value that holds no id, or more than one, is only trimmed.
 */
export const normalizeDocumentRef = (value: string): string => {
  const trimmed = value.trim();
  const uuid = only(trimmed.match(UUID_ANYWHERE));
  if (uuid) return uuid;

  const linked = trimmed.match(DOCUMENT_URL)?.[1];
  if (linked) return `docs_${linked}`;

  return only(trimmed.match(BACKING_ID_ANYWHERE)) ?? trimmed;
};

/** Models send these to mean the root of the library. */
export const isRootRef = (value: string) => ['/', 'null', 'root'].includes(value.trim());

/** A copied id is off by a character or two; more than that is another id. */
const MAX_ID_TYPOS = 3;
/** Ids are random, so this many equal characters do not happen by chance within one library. */
const MIN_ID_PREFIX = 8;

/** Levenshtein distance, given up (as `limit + 1`) once it is over `limit`. */
const editDistance = (a: string, b: string, limit: number): number => {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;

  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    if (Math.min(...current) > limit) return limit + 1;
    previous = current;
  }

  return previous[b.length];
};

const compactId = (value: string) =>
  value
    .toLowerCase()
    .replace(/^docs_/, '')
    .replaceAll('-', '');

const isMiscopiedId = (ref: string, id?: string) => {
  if (!id) return false;
  const target = compactId(id);

  // Shortened for display: "2af6eb88…394efa".
  const [head, tail] = ref.split(/…|\.{3}/).map(compactId);
  if (tail !== undefined)
    return head.length + tail.length >= MIN_ID_PREFIX && target.startsWith(head)
      ? target.endsWith(tail)
      : false;

  const compact = compactId(ref);
  if (compact.length < MIN_ID_PREFIX) return false;
  return target.startsWith(compact) || editDistance(compact, target, MAX_ID_TYPOS) <= MAX_ID_TYPOS;
};

const normalizeName = (value: string) => value.trim().toLowerCase();

/**
 * Documents a reference that is nobody's id most likely means: an id copied with a few wrong
 * characters or cut short, or else the exact title, filename or path.
 */
export const matchDocumentRef = <T extends ReferencedDocument>(
  ref: string,
  documents: readonly T[],
): T[] => {
  const byId = documents.filter(
    ({ documentId, id }) => isMiscopiedId(ref, id) || isMiscopiedId(ref, documentId),
  );
  if (byId.length > 0) return byId;

  const names = new Set([ref, ref.split('/').at(-1)!].map(normalizeName).filter(Boolean));
  return documents.filter(({ filename, title }) =>
    [filename, title].some((name) => !!name && names.has(normalizeName(name))),
  );
};
