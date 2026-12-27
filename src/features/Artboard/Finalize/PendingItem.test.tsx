import type { ArtboardItem, ArtboardRoundView } from '@lobechat/types';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { buildBoardModel } from '../model';
import PendingItem from './PendingItem';

vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTranslation: () => ({
    t: (key: string, options?: { board?: string }) =>
      options?.board ? `${key}:${options.board}` : key,
  }),
}));

const rect = { h: 400, w: 640, x: 0, y: 0 };

const option = (id: string, title: string) => ({
  expected: null,
  flowNodeId: null,
  groupId: 'g1',
  id,
  pageId: 'p1',
  rect,
  roundId: 'r1',
  source: { hash: 'h', kind: 'file' as const, path: `pages/${id}.html` },
  title,
  type: 'html' as const,
});

const artboardWith = (round: Partial<ArtboardRoundView>): ArtboardItem => ({
  acceptanceId: null,
  content: {
    boards: [option('b1', 'Docked bar'), option('b2', 'Floating pill')],
    edges: [],
    groups: [{ desc: '', id: 'g1', kind: 'options', pageId: 'p1', rect, title: 'Bar style' }],
    pages: [{ id: 'p1', name: 'Page 1', sortOrder: 0 }],
    questions: [],
    rounds: [
      {
        batchId: null,
        chosenBoardId: null,
        id: 'r1',
        pageId: 'p1',
        recommendedBoardId: null,
        status: 'open',
        title: 'Which bar?',
        ...round,
      },
    ],
  },
  createdAt: new Date('2026-12-01T00:00:00Z'),
  description: null,
  id: 'art_1',
  phase: 'discuss',
  projectId: null,
  revision: 1,
  taskId: null,
  title: 'Pins',
  topicId: null,
  updatedAt: new Date('2026-12-01T00:00:00Z'),
});

const renderRound = (round: Partial<ArtboardRoundView>) => {
  const [blocker] = buildBoardModel(artboardWith(round), null).blockers;
  render(<PendingItem blocker={blocker} />);
};

describe('PendingItem for a round not yet submitted', () => {
  it('names the board the person picked instead of asking them to choose', () => {
    renderRound({ chosenBoardId: 'b2', recommendedBoardId: 'b1' });

    expect(screen.getByText('artboard.finalize.pending.roundChosen:Floating pill')).toBeTruthy();
    expect(screen.queryByText('artboard.finalize.pending.goChoose')).toBeNull();
  });

  it('names the recommended board when nothing is picked', () => {
    renderRound({ recommendedBoardId: 'b1' });

    expect(screen.getByText('artboard.finalize.pending.roundRecommended:Docked bar')).toBeTruthy();
    expect(screen.queryByText('artboard.finalize.pending.goChoose')).toBeNull();
  });

  it('asks the person to choose when nothing is picked or recommended', () => {
    renderRound({});

    expect(screen.getByText('artboard.finalize.pending.roundUndecided')).toBeTruthy();
    expect(screen.getByText('artboard.finalize.pending.goChoose')).toBeTruthy();
  });
});
