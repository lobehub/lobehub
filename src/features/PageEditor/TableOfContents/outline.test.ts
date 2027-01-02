import { describe, expect, it } from 'vitest';

import { filterHeadings, railRange } from './outline';

const heading = (title: string) => ({
  children: [],
  depth: 2,
  key: title,
  tag: 'h2' as const,
  title,
});

describe('railRange', () => {
  it('draws every heading up to 25', () => {
    expect(railRange(25, 20)).toEqual({ end: 25, start: 0, windowed: false });
  });

  it('centers a 13-line window on the active heading', () => {
    expect(railRange(360, 172)).toEqual({ end: 179, start: 166, windowed: true });
  });

  it('stops the window at either end of the outline', () => {
    expect(railRange(360, 2)).toEqual({ end: 13, start: 0, windowed: true });
    expect(railRange(360, 359)).toEqual({ end: 360, start: 347, windowed: true });
  });

  it('treats no active heading as the first', () => {
    expect(railRange(40, -1)).toEqual({ end: 13, start: 0, windowed: true });
  });
});

describe('filterHeadings', () => {
  const headings = ['Intro', 'Usage', 'FAQ'].map(heading);

  it('keeps every heading for a blank query', () => {
    expect(filterHeadings(headings, '  ')).toBe(headings);
  });

  it('matches part of a title in any case', () => {
    expect(filterHeadings(headings, 'sAg').map(({ title }) => title)).toEqual(['Usage']);
  });
});
