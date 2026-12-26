import type { ChatSemanticSearchChunk, SemanticSearchChunk } from '@lobechat/types';

const segmenter = new Intl.Segmenter('zh', { granularity: 'word' });

const stopWords = new Set([
  '怎样',
  '如何',
  '中的',
  '什么',
  '通过',
  '哪些',
  '可以',
  '视频',
  '怎么',
  '一个',
  '讲了',
]);

const quotedTerms = (text: string) => {
  // Models can replace Chinese quotation marks with ASCII quotes next to a Han character.
  const quotes = /“([^”]+)”|‘([^’]+)’|"([^"]+)"|(?<![\p{Script=Latin}\d])'([^']+)'/gu;
  return [...text.matchAll(quotes)]
    .map((match) => (match[1] ?? match[2] ?? match[3] ?? match[4]).trim())
    .filter((term) => /[\p{L}\p{N}]/u.test(term))
    .slice(0, 11);
};

export const videoSearchTerms = (query: string) => {
  const text = query.trim().toLowerCase().slice(0, 512);
  if (!/[\p{L}\p{N}]/u.test(text)) return [];
  const terms = new Set([...quotedTerms(text), text]);
  for (const { isWordLike, segment } of segmenter.segment(text)) {
    if (terms.size >= 12) break;
    if (isWordLike && segment.length > 1 && !stopWords.has(segment)) terms.add(segment);
  }
  return [...terms];
};

type Candidate = ChatSemanticSearchChunk & { index?: number | null };

const hasBothSides = (text: string) =>
  (text.includes('左') && text.includes('右')) ||
  (/\bleft\b/i.test(text) && /\bright\b/i.test(text));

const asksAboutOneLayout = (text: string) =>
  // Ignore approximate timestamps that use the same words as spatial directions.
  (hasBothSides(text.replaceAll(/(?:秒|分(?:钟)?|小时|\d)\s*左右/g, '')) ||
    /两栏|两侧|\b(?:both sides|two columns)\b/i.test(text)) &&
  !/对比|比较|不同|哪些|所有|[多两](?:页|处|个场景|个画面)|前后|先后|\b(?:compare|contrast|different|across|all|before|after|screens|slides|frames)\b/i.test(
    text,
  );

// Keep the full ranked list for navigation. In the model context, avoid mixing an
// exact target with loosely related chapters. Keep all hits for cross-chapter queries.
export const selectVideoEvidence = (chunks: SemanticSearchChunk[], query: string) => {
  const text = query.trim().toLowerCase().slice(0, 512);
  const terms = quotedTerms(text);
  if (!terms.length) terms.push(text);
  const singleLayout = asksAboutOneLayout(text);
  const exactFiles = new Set<string>();
  const exactHits = new Set<SemanticSearchChunk>();
  for (const chunk of chunks) {
    if (!chunk.fileId || chunk.metadata?.startTime == null) continue;
    const content = chunk.text?.toLowerCase() ?? '';
    if (terms.every((term) => content.includes(term))) {
      exactFiles.add(chunk.fileId);
      exactHits.add(chunk);
    }
  }
  const pairedByFile = new Map<string, boolean>();
  return chunks.filter((chunk) => {
    if (!chunk.fileId || chunk.metadata?.startTime == null) return true;
    if (exactFiles.has(chunk.fileId) && !exactHits.has(chunk)) return false;
    const frame = chunk.metadata.source === 'video-frame';
    if (!pairedByFile.has(chunk.fileId)) {
      pairedByFile.set(
        chunk.fileId,
        singleLayout && frame && hasBothSides(chunk.text?.toLowerCase() ?? ''),
      );
      return true;
    }
    // A second screen can supply a plausible but unrelated panel to a layout answer.
    return !frame || !pairedByFile.get(chunk.fileId);
  });
};

// Weighted reciprocal rank fusion. The normalization keeps scores in [0, 1]
// without treating the lexical count as a cosine similarity.
export const fuseVideoResults = <T extends Candidate>(
  dense: T[],
  lexical: T[],
  topK: number,
  query?: string,
  images: T[] = [],
): T[] => {
  if (!lexical.length && !images.length) return dense.slice(0, topK);
  if (!dense.length && !lexical.length) return images.slice(0, topK);
  const scores = new Map<string, number>();
  const candidates = new Map<string, T>();
  const videos = new Set(lexical.map((item) => item.fileId));
  // On short lists, keep a strong semantic match ahead of incidental word matches.
  const offset = 4;
  const question = query?.trim().toLowerCase().slice(0, 512) ?? '';
  const quotes = quotedTerms(question);
  const weight = (item: T) => {
    const text = item.text?.replace('\nOCR: ', ' ').toLowerCase() ?? '';
    if (text.includes(question)) return 1.1;
    // A long question can contain a short literal from a slide. Only boost the matching hits.
    if (quotes.some((term) => text.includes(term))) return 1.3;
    for (const [, label] of text.matchAll(/\[row\] ([^|\n]+) \| /g)) {
      if (label.length > 1 && question.includes(label)) return 1.3;
    }
    return 0.3;
  };
  const add = (item: T, rank: number, strength: number) => {
    candidates.set(item.id, item);
    scores.set(item.id, (scores.get(item.id) ?? 0) + strength / (offset + 1 + rank));
  };
  dense.forEach((item, rank) => add(item, rank, 1));
  let lexicalWeight = 0;
  let lexicalRank = 0;
  lexical.forEach((item, rank) => {
    const strength = weight(item);
    lexicalWeight = Math.max(lexicalWeight, strength);
    // Equal literal matches share one rank. The SQL tiebreaker is playback order.
    if (rank && item.similarity !== lexical[rank - 1].similarity) lexicalRank = rank;
    add(item, strength > 1 ? lexicalRank : rank, strength);
  });
  // A small margin is common for near-identical slides. Keep those votes weak.
  // Compare only scores from the same image encoder, never with text cosine scores.
  const margin = images.length > 1 ? images[0].similarity - images[1].similarity : 0;
  const color = question.match(
    /[红橙黄绿青蓝紫粉棕黑灰白]色|\b(?:red|orange|yellow|green|cyan|blue|violet|purple|pink|brown|black|grey|gray|white)\b/u,
  )?.[0];
  // Pixel matches must reach the model even if the caption omitted the requested color.
  const missingColor =
    color && ![...dense, ...lexical].some((row) => row.text?.toLowerCase().includes(color));
  const imageWeight = !images.length
    ? 0
    : missingColor
      ? 1.35
      : 0.3 + Math.min(1, Math.max(0, margin) * 50);
  images.forEach((item, rank) => add(item, rank, rank ? 0.25 : imageWeight));
  const scale = (offset + 1) / ((dense.length ? 1 : 0) + lexicalWeight + imageWeight);
  const ranked = [...candidates.values()]
    .map((item) => ({
      ...item,
      similarity: Math.min(1, scores.get(item.id)! * scale),
    }))
    .sort((a, b) => b.similarity - a.similarity);

  // Adjacent narration often contains the explanation for a slide. Only collapse
  // identical evidence, or the same complete table for an explicit row lookup.
  const evidence = (hit: T) => {
    const text = hit.text?.replace(/^\[\d\d:\d\d:\d\d–\d\d:\d\d:\d\d\]\s*/, '');
    const rows = text
      ?.split('OCR: ')[1]
      ?.split(' · ')
      .filter((line) => line.startsWith('[Row] '));
    if (rows?.some((row) => question.includes(row.slice(6).split(' | ')[0].toLowerCase())))
      return rows.sort().join('\n');
    return text;
  };
  const result: T[] = [];
  for (const hit of ranked) {
    if (result.length >= topK) break;
    if (
      videos.has(hit.fileId) &&
      result.some(
        (prev) =>
          prev.fileId === hit.fileId &&
          prev.index != null &&
          hit.index != null &&
          Math.abs(prev.index - hit.index) <= 1 &&
          !!hit.text &&
          evidence(prev) === evidence(hit),
      )
    )
      continue;
    result.push(hit);
  }
  return result;
};
