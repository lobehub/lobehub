import type { ArtboardContent } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { summarizeArtboard } from './artboardSummary';

const content = (overrides: object): ArtboardContent =>
  ({
    boards: [],
    edges: [],
    groups: [],
    pages: [],
    questions: [],
    rounds: [],
    ...overrides,
  }) as any;

const board = (id: string, overrides: object = {}) => ({
  id,
  rect: { h: 400, w: 640, x: 0, y: 0 },
  type: 'html',
  ...overrides,
});

describe('summarizeArtboard', () => {
  it('shows the first three screens and counts them all, without the flow decisions', () => {
    const summary = summarizeArtboard(
      content({
        boards: [
          board('a'),
          board('if', { type: 'decision' }),
          board('b', { type: 'image' }),
          board('c'),
          board('d'),
        ],
      }),
    );

    expect(summary.shown.map((board) => board.id)).toEqual(['a', 'b', 'c']);
    expect(summary.boardCount).toBe(4);
  });

  it.each([
    ['desktop screens keep 16:10', [{ h: 900, w: 1440 }], 1.6],
    [
      'one square screen makes the row square',
      [
        { h: 400, w: 640 },
        { h: 480, w: 480 },
      ],
      1,
    ],
    ['a phone screen is cut to a square', [{ h: 844, w: 390 }], 1],
    ['a very wide screen does not flatten the row', [{ h: 200, w: 1200 }], 1.6],
    ['a board with no screens has the default shape', [], 1.6],
  ])('%s', (_, rects, expected) => {
    const boards = rects.map((rect, i) => board(String(i), { rect }));

    expect(summarizeArtboard(content({ boards })).aspectRatio).toBe(expected);
  });

  it('counts only open rounds and unanswered questions as waiting for the reader', () => {
    const summary = summarizeArtboard(
      content({
        questions: [{ answered: true }, { answered: false }],
        rounds: [{ status: 'open' }, { status: 'decided' }],
      }),
    );

    expect(summary.pendingCount).toBe(2);
  });
});
