import type { ToolProjector } from '../types';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * Build a projector for a search whose card lists its hits and whose chip
 * counts them.
 *
 * Two tools share this shape exactly — `lobe-web-browsing/search` with
 * `results`, `builtin-knowledge-base/searchKnowledgeBase` with `fileResults` — and
 * in both the hit list IS the state. Nothing smaller can be kept for the card,
 * because the card renders all of it; what makes them projectable is WHEN. The
 * card mounts with the row's expansion, while the collapsed chip needs one
 * number: how many hits came back, and whether any did.
 *
 * So the hits go and their count is pinned as `resultCount`. The chip reads
 * that, falling back to the array for payloads stored before this existed.
 * `resultCount` is pinned rather than recomputed because the array it came from
 * is exactly what got dropped — and it must survive an empty result, which is
 * why the chip distinguishes "0 hits" from "not settled yet".
 */
const createSearchResultProjector = (
  listKeys: string[],
  countHits: (state: Record<string, unknown>) => number | undefined = (state) =>
    listKeys.map((key) => state[key]).find(Array.isArray)?.length,
): ToolProjector => {
  const dropped = new Set(listKeys);

  return ({ pluginState }) => {
    if (!isRecord(pluginState)) return { content: null, storedPayloadNeededBy: 'render' };

    const resultCount = countHits(pluginState);
    const rest = Object.fromEntries(
      Object.entries(pluginState).filter(([key]) => !dropped.has(key)),
    );

    return {
      content: null,
      pluginState: { ...rest, ...(resultCount !== undefined && { resultCount }) },
      storedPayloadNeededBy: 'render',
    };
  };
};

/** `lobe-web-browsing/search` — `{ costTime, query, resultNumbers, results }`. */
export const webSearchProjector = createSearchResultProjector(['results']);

/**
 * `builtin-knowledge-base/searchKnowledgeBase`. Three hit lists, all card-only: `chunks` are the
 * matches behind `fileResults`, and `documents` come from the full-text search. The chip counts
 * what the card lists: the files, plus the documents that are not one of them.
 */
export const searchKnowledgeBaseProjector = createSearchResultProjector(
  ['fileResults', 'chunks', 'documents'],
  ({ documents, fileResults }) => {
    if (!Array.isArray(fileResults) && !Array.isArray(documents)) return undefined;

    const files = Array.isArray(fileResults) ? fileResults.filter(isRecord) : [];
    const fileIds = new Set(files.map(({ fileId }) => fileId));
    const others = (Array.isArray(documents) ? documents.filter(isRecord) : []).filter(
      ({ documentId, fileId }) => !fileIds.has(fileId ?? documentId),
    );
    return files.length + others.length;
  },
);
