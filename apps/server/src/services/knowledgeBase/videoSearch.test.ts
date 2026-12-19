// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { fuseVideoResults, videoSearchTerms } from './videoSearch';

const hit = (id: string, index: number, fileId = 'lecture') => ({
  fileId,
  fileName: 'sample.ts',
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
    expect(terms).not.toContain('怎样');
    expect(terms).toEqual(expect.arrayContaining(['image_map', '布局', '识别']));
    expect(videoSearchTerms('  % _   ')).toEqual([]);
    expect(videoSearchTerms('image_map')).toEqual(['image_map']);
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

  it('ranks an exact slide term above generic words that match another chapter', () => {
    const page = hit('OCR: [Row] Product images | .png, .jpg', 40);
    const other = hit('Common document types', 10);
    const dense = [other, ...Array.from({ length: 16 }, (_, i) => hit(String(i), i)), page];
    for (const query of [
      "What document types are in 'Product images'?",
      'Product images extensions',
    ]) {
      expect(fuseVideoResults(dense, [page, other], 1, query)[0].id).toBe(page.id);
    }
    expect(
      fuseVideoResults(dense, [hit('OCR: File names', 2), other], 1, 'Find “File names”')[0].id,
    ).toBe('OCR: File names');
  });

  it('keeps complementary adjacent speech and preserves other files', () => {
    const items = [hit('a', 0), hit('b', 1), hit('c', 1, 'other')];
    expect(fuseVideoResults(items, items, 5).map((item) => item.id)).toEqual(['a', 'b', 'c']);
  });

  it('deduplicates only identical adjacent content, ignoring timecode prefixes', () => {
    const items = [hit('[00:00:00–00:00:30] repeated', 0), hit('[00:00:30–00:01:00] repeated', 1)];
    expect(fuseVideoResults(items, items, 5)).toHaveLength(1);
  });

  it('uses semantic relevance to break lexical ties between repeated frames', () => {
    const first = hit('Opening frame with logs', 15);
    const second = hit('Detailed frame with logs', 16);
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

  it('fuses image ranks independently and keeps text-only searches stable', () => {
    const scene = hit('diagram', 2);
    const page = hit('manual', 1);
    const other = hit('other scene', 4);
    expect(fuseVideoResults([], [], 2, 'red arrow', [scene, other])).toMatchObject([
      { id: 'diagram' },
      { id: 'other scene' },
    ]);
    const result = fuseVideoResults([page, scene], [], 3, 'blue graph', [scene, other]);
    expect(result.map((item) => item.id)).toEqual(['diagram', 'manual', 'other scene']);
    expect(result.every((item) => item.similarity > 0 && item.similarity <= 1)).toBe(true);
    expect(fuseVideoResults([page], [], 1, 'manual', [])).toEqual([page]);
  });

  it('includes a strong pixel match for a color cue missing from the captions', () => {
    const generic = Array.from({ length: 5 }, (_, index) => hit('A code sample ' + index, index));
    const selected = hit('IDE', 12);
    const frames = [selected, hit('Editor', 15)];
    const ranked = fuseVideoResults(generic, generic, 3, 'blue highlighted lines of code', frames);
    expect(ranked.map((row) => row.id)).toContain(selected.id);
    expect(fuseVideoResults(generic, generic, 1, 'A code sample 0', frames)[0].id).toBe(
      generic[0].id,
    );
  });

  it('does not alter plain vector results without keyword hits', () => {
    const items = [hit('a', 0), hit('b', 1)];
    expect(fuseVideoResults(items, [], 2)).toEqual(items);
  });
});
