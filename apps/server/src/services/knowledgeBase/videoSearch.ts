import type { SemanticSearchChunk } from '@lobechat/types';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

const normalizeQuery = (query: string) => query.trim().toLowerCase().slice(0, 512);

// Do not boost a numeric term because it appears in the generated time label.
const transcriptText = (text: string | null) =>
  text?.replace(/^\[\d{2,}:\d{2}:\d{2}–\d{2,}:\d{2}:\d{2}\] /, '').toLowerCase() ?? '';

const quotedTerms = (text: string) => {
  // Models can replace Chinese quotation marks with ASCII quotes next to a Han character.
  const quotes = /“([^”]+)”|‘([^’]+)’|"([^"]+)"|(?<![\p{Script=Latin}\d])'([^']+)'/gu;
  return [...text.matchAll(quotes)]
    .map((match) => (match[1] ?? match[2] ?? match[3] ?? match[4]).trim())
    .filter((term) => /[\p{L}\p{N}]/u.test(term))
    .slice(0, 11);
};

export const videoSearchTerms = (query: string) => {
  const text = normalizeQuery(query);
  if (!/[\p{L}\p{N}]/u.test(text)) return [];
  const terms = new Set([...quotedTerms(text), text]);
  for (const { isWordLike, segment } of segmenter.segment(text)) {
    if (terms.size >= 12) break;
    if (isWordLike && segment.length > 1) terms.add(segment);
  }
  return [...terms];
};

// Only narrow the model context when the file contains all quoted terms in one chunk.
// Leave the full ranked result available for browsing and multi-file searches.
export const selectVideoEvidence = (chunks: SemanticSearchChunk[], query: string) => {
  const terms = quotedTerms(normalizeQuery(query));
  if (!terms.length) return chunks;

  const exact = new Set(
    chunks.filter((chunk) => {
      if (!chunk.fileId || chunk.metadata?.startTime == null) return false;
      const text = transcriptText(chunk.text);
      return terms.every((term) => text.includes(term));
    }),
  );
  const files = new Set([...exact].map((chunk) => chunk.fileId));
  return chunks.filter(
    (chunk) => chunk.metadata?.startTime == null || !files.has(chunk.fileId) || exact.has(chunk),
  );
};

// Rank fusion puts keyword and vector matches on a common scale. Chunk IDs
// distinguish the same words spoken at different times.
export const fuseVideoResults = <T extends Pick<SemanticSearchChunk, 'id' | 'similarity' | 'text'>>(
  dense: T[],
  lexical: T[],
  topK: number,
  query = '',
): T[] => {
  if (!lexical.length) return dense.slice(0, topK);

  const question = normalizeQuery(query);
  const quotes = quotedTerms(question);
  const candidates = new Map<string, T>();
  const offset = 5;
  const add = (item: T, rank: number, weight: number) => {
    const score = candidates.get(item.id)?.similarity ?? 0;
    candidates.set(item.id, { ...item, similarity: score + weight / (offset + rank) });
  };
  dense.forEach((item, rank) => add(item, rank, 1));

  let lexicalRank = 0;
  let maxWeight = 0;
  lexical.forEach((item, rank) => {
    const text = transcriptText(item.text);
    const exact = text.includes(question) || quotes.some((term) => text.includes(term));
    // Prefer exact phrases to incidental word matches. Equal exact matches
    // share a rank so their semantic relevance breaks the tie.
    const weight = exact ? 1.25 : 0.25;
    if (rank && item.similarity !== lexical[rank - 1].similarity) lexicalRank = rank;
    add(item, exact ? lexicalRank : rank, weight);
    maxWeight = Math.max(maxWeight, weight);
  });

  const scale = offset / ((dense.length ? 1 : 0) + maxWeight);
  return [...candidates.values()]
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, topK)
    .map((item) => ({ ...item, similarity: Math.min(1, item.similarity * scale) }));
};
