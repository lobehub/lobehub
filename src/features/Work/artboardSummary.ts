import type { ArtboardContent } from '@lobechat/types';

const MAX_SHOWN = 3;
const WIDEST = 16 / 10;
const TALLEST = 1;

/** What an artboard's card says: its first screens and how much waits for the reader. */
export const summarizeArtboard = ({ boards, questions, rounds }: ArtboardContent) => {
  // A decision board is a flow's branch label, with no picture of its own.
  const screens = boards.filter((board) => board.type !== 'decision');
  const shown = screens.slice(0, MAX_SHOWN);
  return {
    // One shape for the row: a square screen fits whole, a phone screen shows its top.
    aspectRatio: Math.max(TALLEST, Math.min(WIDEST, ...shown.map(({ rect }) => rect.w / rect.h))),
    boardCount: screens.length,
    pendingCount:
      rounds.filter((round) => round.status === 'open').length +
      questions.filter((question) => !question.answered).length,
    shown,
  };
};
