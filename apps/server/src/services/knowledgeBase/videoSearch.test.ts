// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { fuseVideoResults, videoSearchTerms } from './videoSearch';

const hit = (id: string, index: number, fileId = 'recording') => ({
  fileId,
  fileName: 'sample.webm',
  id,
  index,
  metadata: { endTime: index * 30 + 30, startTime: index * 30 },
  similarity: 0.78,
  text: id,
  type: 'DocumentChunk',
});

describe('video hybrid search', () => {
  it('preserves identifiers and segments Chinese questions', () => {
    const terms = videoSearchTerms('怎样用 image_map 做布局识别？');
    expect(terms).toEqual(expect.arrayContaining(['image_map', '布局', '识别']));
    expect(videoSearchTerms('  % _   ')).toEqual([]);
    expect(videoSearchTerms('image_map')).toEqual(['image_map']);
    const many = videoSearchTerms('lots of words '.repeat(1000) + 'sensitive');
    expect(many.length).toBeLessThanOrEqual(12);
    expect(many.every((term) => term.length <= 512 && !term.includes('sensitive'))).toBe(true);
  });

  it('gives dual hits priority, keeps lexical-only results and caps by topK', () => {
    const result = fuseVideoResults(
      [hit('v', 1), hit('both', 5)],
      [hit('k', 10), hit('both', 5)],
      3,
    );
    expect(result[0].id).toEqual('both');
    expect(result.map((c) => c.id).sort()).toEqual(['both', 'k', 'v']);
    expect(result[0].similarity).toBeGreaterThan(result[1].similarity);
    expect(fuseVideoResults([], [hit('k', 1), hit('other', 4)], 1)).toHaveLength(1);
  });

  it('keeps quoted terms intact when the question includes boilerplate', () => {
    const terms = videoSearchTerms("Find 'Office files', “Product images” and ‘.png’");
    expect(terms.slice(0, 3)).toEqual(['office files', 'product images', '.png']);
    expect(videoSearchTerms("何谓'page layout'？")[0]).toBe('page layout');
    expect(videoSearchTerms("don't use the speaker's name")[0]).toBe(
      "don't use the speaker's name",
    );
    expect(videoSearchTerms("What’s the speaker's name?")[0]).toBe("what’s the speaker's name?");
  });

  it('ranks a quoted phrase above incidental matches from a longer question', () => {
    const phrase = hit('Team approval', 40);
    const other = hit('Team schedule', 10);
    const dense = [other, ...Array.from({ length: 16 }, (_, i) => hit(String(i), i)), phrase];
    expect(fuseVideoResults(dense, [phrase, other], 1, 'When is “team approval” due?')[0].id).toBe(
      phrase.id,
    );
  });

  it('keeps complementary adjacent speech and preserves other files', () => {
    const items = [hit('a', 0), hit('b', 1), hit('c', 1, 'other')];
    expect(fuseVideoResults(items, items, 5).map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });

  it('keeps separate occurrences of the same words at different times', () => {
    const items = [hit('[00:00:00–00:00:30] repeated', 0), hit('[00:00:30–00:01:00] repeated', 1)];
    expect(fuseVideoResults(items, items, 5)).toHaveLength(2);
  });

  it('normalizes keyword ranks when the vector provider is offline', () => {
    const items = [
      { ...hit('one', 1), similarity: 14 },
      { ...hit('two', 2), similarity: 1 },
    ];
    const hits = fuseVideoResults([], items, 2, 'one');
    expect(hits.map((row) => row.id)).toEqual(['one', 'two']);
    expect(hits.every((row) => row.similarity <= 1 && row.similarity > 0)).toBe(true);
  });

  it('uses semantic relevance to break lexical ties between excerpts', () => {
    const first = hit('Opening statement with logs', 15);
    const second = hit('Detailed statement with logs', 16);
    const dense = [...Array.from({ length: 19 }, (_, i) => hit(String(i), i * 3)), second];
    expect(fuseVideoResults(dense, [first, second], 1, 'Show “logs”')[0].id).toBe(second.id);
  });

  it('keeps the top paraphrase ahead of weak matches from a long question', () => {
    const dense = Array.from({ length: 20 }, (_, i) => hit(String(i), i * 3));
    const lexical = [dense[9], dense[6], dense[5], dense[3]];
    expect(
      fuseVideoResults(dense, lexical, 3, 'how are these files extracted?')
        .map((c) => c.id)
        .slice(0, 2),
    ).toEqual(['0', '1']);
  });

  it('does not alter plain vector results without keyword hits', () => {
    const items = [hit('a', 0), hit('b', 1)];
    expect(fuseVideoResults(items, [], 2)).toEqual(items);
  });
});
