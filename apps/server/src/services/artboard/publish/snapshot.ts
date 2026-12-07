import { createHash } from 'node:crypto';

import type { ArtboardBoardView, ArtboardItem, ArtboardPublishSnapshot } from '@lobechat/types';

import { withoutDraftPicks } from '../view';

export interface ArtboardPublishFileRef {
  hash: string;
  path: string;
}

export interface ArtboardPropsCopy {
  boardId: string;
  path: string;
  props: Record<string, unknown>;
  sourcePath: string;
}

/**
 * A published site is static files, so a board with props gets its own copy of the page beside
 * the original (relative links keep working). The name carries a props hash: changed props are
 * a new file, which both busts caches and shows up in the snapshot hash as an update.
 */
export const artboardPropsCopies = (boards: ArtboardBoardView[]): ArtboardPropsCopy[] =>
  boards.flatMap((board) => {
    if (board.type !== 'html' || !board.props || !board.source) return [];
    const { path: sourcePath } = board.source;
    const dot = sourcePath.lastIndexOf('.');
    const stem = dot > sourcePath.lastIndexOf('/') ? sourcePath.slice(0, dot) : sourcePath;
    const ext = sourcePath.slice(stem.length);
    const propsHash = createHash('sha1').update(JSON.stringify(board.props)).digest('hex');
    return [
      {
        boardId: board.id,
        path: `${stem}.${board.id}.${propsHash.slice(0, 8)}${ext}`,
        props: board.props,
        sourcePath,
      },
    ];
  });

export const buildArtboardPublishSnapshot = (
  artboard: ArtboardItem,
  { publishedAt }: { publishedAt: string },
): ArtboardPublishSnapshot => {
  const { content } = withoutDraftPicks(artboard);
  const copyPaths = new Map(
    artboardPropsCopies(content.boards).map((copy) => [copy.boardId, copy.path]),
  );
  return {
    boards: content.boards.map((board) => ({
      groupId: board.groupId,
      id: board.id,
      pageId: board.pageId,
      rect: board.rect,
      roundId: board.roundId,
      source:
        board.source && copyPaths.has(board.id)
          ? { ...board.source, path: copyPaths.get(board.id)! }
          : board.source,
      title: board.title,
      type: board.type,
    })),
    description: artboard.description,
    edges: content.edges.map((edge) => ({
      condition: edge.condition,
      from: edge.from,
      id: edge.id,
      isDefault: edge.isDefault,
      label: edge.label,
      to: edge.to,
    })),
    groups: content.groups,
    pages: content.pages,
    publishedAt,
    rounds: content.rounds.map((round) => ({
      chosenBoardId: round.chosenBoardId,
      id: round.id,
      pageId: round.pageId,
      recommendedBoardId: round.recommendedBoardId,
      status: round.status,
      title: round.title,
    })),
    title: artboard.title,
    version: 1,
  };
};

// Files are part of what was shared: a page's stylesheet or image can change without any board moving.
export const hashArtboardSnapshot = (
  { publishedAt: _, ...rest }: ArtboardPublishSnapshot,
  files: ArtboardPublishFileRef[],
) =>
  createHash('sha256')
    .update(
      JSON.stringify({
        ...rest,
        files: files
          .map(({ hash, path }) => [path, hash])
          .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      }),
    )
    .digest('hex');
