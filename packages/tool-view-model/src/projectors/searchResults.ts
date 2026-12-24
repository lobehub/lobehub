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

  return ({ apiName, pluginState }) => {
    if (!isRecord(pluginState)) return { content: null, storedPayloadNeededBy: 'render' };

    const resultCount = countHits(pluginState);
    const rest = Object.fromEntries(
      Object.entries(pluginState).filter(([key]) => !dropped.has(key)),
    );

    const videoCitations = apiName === 'searchKnowledgeBase' ? getVideoCitations(pluginState) : [];
    return {
      content: null,
      pluginState: {
        ...rest,
        ...(resultCount !== undefined && { resultCount }),
        ...(videoCitations.length && { videoCitations }),
      },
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
 * Inline video citations keep only the time ranges and identifiers of the selected chunks.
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

export interface VideoCitation {
  chunkId: string;
  endTime: number;
  fileId: string;
  startTime: number;
}

// Keep only the identifiers and playback bounds. The original transcript remains in the tool card.
export const getVideoCitations = (state: unknown): VideoCitation[] => {
  if (!isRecord(state)) return [];
  const raw = Array.isArray(state.chunks);
  const rows = raw ? state.chunks : state.videoCitations;
  if (!Array.isArray(rows)) return [];

  // An empty shortlist still excludes every chunk. Legacy cards only have chunks.
  const files = raw && Array.isArray(state.fileResults) ? state.fileResults : undefined;
  const shortlist = new Map<string, Set<string>>();
  if (files) {
    for (const file of files) {
      if (!isRecord(file) || typeof file.fileId !== 'string' || !Array.isArray(file.topChunks))
        continue;
      const ids = new Set<string>();
      for (const chunk of file.topChunks) {
        if (isRecord(chunk) && typeof chunk.id === 'string') ids.add(chunk.id);
      }
      if (ids.size) shortlist.set(file.fileId, ids);
    }
  }
  const citations: VideoCitation[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    if (raw && (typeof row.fileName !== 'string' || !/\.ts$/i.test(row.fileName))) continue;
    const times = raw ? row.metadata : row;
    if (!isRecord(times)) continue;
    const { startTime, endTime } = times;
    const chunkId = raw ? row.id : row.chunkId;
    const fileId = row.fileId;
    if (
      typeof chunkId !== 'string' ||
      !chunkId ||
      typeof fileId !== 'string' ||
      !fileId ||
      typeof startTime !== 'number' ||
      !Number.isFinite(startTime) ||
      startTime < 0 ||
      typeof endTime !== 'number' ||
      !Number.isFinite(endTime) ||
      endTime <= startTime
    )
      continue;
    if (files && !shortlist.get(fileId)?.has(chunkId)) continue;
    citations.push({ chunkId, endTime, fileId, startTime });
  }
  return citations;
};
