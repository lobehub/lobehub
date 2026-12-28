import type { ArtboardBoardView, ArtboardItem } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { buildBoardPrompt } from './boardPrompt';

const board = (patch: Partial<ArtboardBoardView> = {}): ArtboardBoardView => ({
  expected: null,
  flowNodeId: null,
  groupId: 'abg_1',
  id: 'b1',
  pageId: 'abp_1',
  rect: { h: 400, w: 640, x: 0, y: 0 },
  roundId: null,
  source: { hash: 'h', kind: 'file', path: 'pages/card.html' },
  title: 'Character sheet',
  type: 'html',
  ...patch,
});

const model = {
  artboard: {
    content: {
      groups: [{ id: 'abg_1', title: 'Q2' }],
      pages: [{ id: 'abp_1', name: 'Round two' }],
    },
    id: 'art_1',
    title: 'Agent look',
  } as unknown as ArtboardItem,
};
const url = 'https://app.lobehub.com/artboards/art_1?board=b1';

describe('buildBoardPrompt', () => {
  it('names the board, where it sits and how to read it', () => {
    expect(buildBoardPrompt({ board: board(), model, url })).toBe(
      [
        'LobeHub artboard board: Character sheet (b1)',
        'Artboard: Agent look (art_1)',
        'Page: Round two (abp_1)',
        'Group: Q2 (abg_1)',
        'File: pages/card.html',
        `Link: ${url}`,
        '',
        'Read this board with your artboard tool, or with the LobeHub CLI:',
        '',
        'lh artboard read art_1',
        'lh artboard file read art_1 pages/card.html',
      ].join('\n'),
    );
  });

  it('scopes the commands to the workspace the artboard belongs to', () => {
    const prompt = buildBoardPrompt({ board: board(), model, url, workspaceId: 'ws_1' });

    expect(prompt).toContain('LOBEHUB_WORKSPACE_ID=ws_1 lh artboard read art_1\n');
    expect(prompt).toContain('LOBEHUB_WORKSPACE_ID=ws_1 lh artboard file read art_1 pages/');
  });

  it('offers no file command for a picture, which has no text to print', () => {
    const source = { hash: 'h', kind: 'file' as const, path: 'shots/home.png' };
    const prompt = buildBoardPrompt({ board: board({ source, type: 'image' }), model, url });

    expect(prompt).toContain('File: shots/home.png');
    expect(prompt).not.toContain('file read');
  });

  it('leaves out the group and the file a board does not have', () => {
    const prompt = buildBoardPrompt({
      board: board({ groupId: null, source: null, type: 'decision' }),
      model,
      url,
    });

    expect(prompt).not.toMatch(/Group:|File:|file read/);
  });
});
