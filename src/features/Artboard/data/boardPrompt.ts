import type { ArtboardBoardView } from '@lobechat/types';

import type { BoardModel } from '../model';

interface BoardPromptParams {
  board: ArtboardBoardView;
  model: Pick<BoardModel, 'artboard'>;
  url: string;
  /** Set for a workspace's artboard: `lh artboard` takes its scope from the environment. */
  workspaceId?: string | null;
}

/**
 * A pasteable prompt that points another agent at one board: where it sits, which
 * file draws it, and how to read both.
 */
export const buildBoardPrompt = ({ board, model, url, workspaceId }: BoardPromptParams) => {
  const { artboard } = model;
  const { content } = artboard;
  const page = content.pages.find((item) => item.id === board.pageId);
  const group = content.groups.find((item) => item.id === board.groupId);
  const path = board.source?.path;
  const lh = `${workspaceId ? `LOBEHUB_WORKSPACE_ID=${workspaceId} ` : ''}lh artboard`;

  return [
    `LobeHub artboard board: ${board.title} (${board.id})`,
    `Artboard: ${artboard.title} (${artboard.id})`,
    ...(page ? [`Page: ${page.name} (${page.id})`] : []),
    ...(group ? [`Group: ${group.title} (${group.id})`] : []),
    ...(path ? [`File: ${path}`] : []),
    `Link: ${url}`,
    '',
    'Read this board with your artboard tool, or with the LobeHub CLI:',
    '',
    `${lh} read ${artboard.id}`,
    ...(path && board.type === 'html' ? [`${lh} file read ${artboard.id} ${path}`] : []),
  ].join('\n');
};
