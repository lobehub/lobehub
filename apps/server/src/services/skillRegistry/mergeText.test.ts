import { describe, expect, it } from 'vitest';

import { mergeText } from './mergeText';

const base = ['# Log', '', '- one', '- two', '- three', ''].join('\n');

describe('mergeText', () => {
  it('keeps edits to different lines of one text', () => {
    expect(
      mergeText(base, base.replace('- three', '- THREE'), base.replace('- one', '- ONE')),
    ).toBe('# Log\n\n- ONE\n- two\n- THREE\n');
  });

  it('keeps both entries when two runs append to one log, the published one first', () => {
    const args = [base, `${base}- mine\n`, `${base}- theirs\n`] as const;

    expect(mergeText(...args, { keepBothInsertions: true })).toBe(`${base}- theirs\n- mine\n`);
    expect(mergeText(...args)).toBeUndefined();
  });

  it('keeps both appended entries without a final newline', () => {
    expect(mergeText('a', 'a\nmine', 'a\ntheirs', { keepBothInsertions: true })).toBe(
      'a\ntheirs\nmine',
    );
  });

  it('applies a change both sides made once', () => {
    const fixed = base.replace('- two', '- 2');

    expect(mergeText(base, fixed, `${fixed}- theirs\n`)).toBe(`${fixed}- theirs\n`);
    expect(mergeText(base, fixed, fixed)).toBe(fixed);
  });

  it.each([
    ['the same line', '- two', '- mine', '- two', '- theirs'],
    ['neighbouring lines', '- two', '- mine', '- three', '- theirs'],
    ['a line the other side removed', '- two', '- mine', '- two\n', ''],
  ])('refuses edits to %s', (_, mineFrom, mineTo, theirsFrom, theirsTo) => {
    expect(
      mergeText(base, base.replace(mineFrom, mineTo), base.replace(theirsFrom, theirsTo), {
        keepBothInsertions: true,
      }),
    ).toBeUndefined();
  });

  it('refuses an insertion right where the other side rewrote', () => {
    expect(
      mergeText(base, base.replace('- two', '- mine\n- two'), base.replace('- two', '- theirs'), {
        keepBothInsertions: true,
      }),
    ).toBeUndefined();
  });

  it('tells a deleted line from one replaced by a blank line', () => {
    expect(mergeText('a\nb\nc', 'a\nc', 'a\n\nc')).toBeUndefined();
    expect(mergeText('a\nb\nc', 'a\n\nc', 'a\nc')).toBeUndefined();
    expect(mergeText('a\nb\nc\nd', 'a\nc\nd!', 'a\nc\nd')).toBe('a\nc\nd!');
  });

  it('loses no line on random edits to separate parts', () => {
    let seed = 7;
    const random = (max: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % max;
    };
    for (let round = 0; round < 300; round++) {
      const lines = Array.from({ length: 12 }, (_, index) => `line ${index}`);
      const [mine, theirs] = [[...lines], [...lines]];
      mine[random(5)] = `mine ${round}`;
      theirs[7 + random(5)] = `theirs ${round}`;
      const merged = mergeText(lines.join('\n'), mine.join('\n'), theirs.join('\n'));

      expect(merged?.split('\n')).toEqual(
        lines.map((line, index) =>
          mine[index] !== line ? mine[index] : theirs[index] !== line ? theirs[index] : line,
        ),
      );
    }
  });
});
