import { describe, expect, it } from 'vitest';

import type { ArtboardBoardView, ArtboardContent } from './artboard';
import { checkArtboard, formatArtboardCheck } from './artboardReadiness';

const rect = { h: 400, w: 640, x: 0, y: 0 };

const board = (id: string, patch: Partial<ArtboardBoardView> = {}): ArtboardBoardView => ({
  expected: `sees ${id}`,
  flowNodeId: null,
  groupId: 'abg_journey',
  id,
  pageId: 'abp_1',
  rect,
  roundId: null,
  source: { hash: 'h_1', kind: 'file', path: `pages/${id}.html` },
  title: id.toUpperCase(),
  type: 'html',
  ...patch,
});

const edge = (from: string, to: string) => ({
  condition: null,
  flowEdgeId: null,
  from,
  id: `${from}-${to}`,
  isDefault: false,
  label: '',
  to,
});

const journey = { desc: '', id: 'abg_journey', kind: 'journey' as const, pageId: 'abp_1', rect };

const content = (patch: Partial<ArtboardContent> = {}): ArtboardContent => ({
  boards: [board('b1'), board('b2')],
  edges: [edge('b1', 'b2')],
  groups: [{ ...journey, title: 'Flow' }],
  pages: [{ id: 'abp_1', name: 'Page 1', sortOrder: 0 }],
  questions: [],
  rounds: [],
  ...patch,
});

const openRound = {
  batchId: null,
  chosenBoardId: null,
  id: 'r1',
  pageId: 'abp_1',
  recommendedBoardId: null,
  status: 'open' as const,
  title: 'Layout',
};

describe('checkArtboard', () => {
  it('is clean for a connected journey whose boards all have a check', () => {
    expect(checkArtboard(content())).toEqual({
      errors: [],
      pending: [],
      status: 'clean',
      warnings: [],
    });
  });

  it('reports what the agent must fix as errors', () => {
    const report = checkArtboard(
      content({
        boards: [board('b1'), board('b2', { expected: '' }), board('b3')],
        edges: [edge('b1', 'b2'), edge('b2', 'b3'), edge('b3', 'b2')],
      }),
    );
    expect(report.status).toBe('issues');
    expect(report.errors).toEqual([{ boardId: 'b2', code: 'missing_check' }]);
  });

  it('counts two starting screens as an error even while a round waits for the user', () => {
    const report = checkArtboard(
      content({ boards: [board('b1'), board('b2'), board('b3')], rounds: [openRound] }),
    );
    expect(report.status).toBe('issues');
    expect(report.errors).toEqual([{ code: 'entry_count', entryBoardIds: ['b1', 'b3'] }]);
    expect(report.pending).toEqual([{ code: 'open_round', roundId: 'r1' }]);
  });

  it('is waiting, not failing, when only the user has something left to do', () => {
    const report = checkArtboard(content({ rounds: [openRound] }));
    expect(report.status).toBe('waiting');
    expect(report.errors).toEqual([]);
  });

  it('counts a question the user answered as the agent’s to close, not as waiting', () => {
    const question = {
      boardId: null,
      content: '入口放哪？',
      groupId: null,
      id: 'c1',
      pageId: 'abp_1',
    };
    const answered = content({ questions: [{ ...question, answered: true }] });
    const waiting = content({ questions: [{ ...question, answered: false }] });

    expect(checkArtboard(answered).errors).toEqual([{ code: 'open_question', commentId: 'c1' }]);
    expect(formatArtboardCheck(answered, checkArtboard(answered))[1]).toBe(
      '- error: the user answered your question c1 "入口放哪？": reply in it to use the answer, which closes it',
    );
    expect(checkArtboard(waiting).status).toBe('waiting');
  });

  it('only warns about an artboard without a journey: a gallery has none', () => {
    const report = checkArtboard(content({ edges: [], groups: [] }));
    expect(report.status).toBe('clean');
    expect(report.warnings).toEqual([{ code: 'no_journey' }]);
  });
});

describe('formatArtboardCheck', () => {
  it('names each board an error is about', () => {
    const board3 = content({
      boards: [board('b1'), board('b2'), board('b3', { expected: null })],
      edges: [edge('b1', 'b2')],
    });
    expect(formatArtboardCheck(board3, checkArtboard(board3))).toEqual([
      'check: issues · 2 errors · 0 warnings · 0 waiting on the user',
      '- error: journey board b3 "B3" has no acceptance check: set its expected result',
      '- error: the journey has 2 starting screens (b1 "B1", b3 "B3"): exactly one journey board may have no edge pointing to it, and every other one must be reached from it',
    ]);
  });

  it('lists what waits for the user without calling it an error', () => {
    const waiting = content({ rounds: [openRound] });
    expect(formatArtboardCheck(waiting, checkArtboard(waiting))).toEqual([
      'check: waiting · 0 errors · 0 warnings · 1 waiting on the user',
      '- waiting: round r1 "Layout" is open until the user submits it',
    ]);
  });
});
