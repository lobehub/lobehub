import { DEFAULT_BLOCK_ANCHOR_PADDING } from '@lobehub/editor/react';
import { describe, expect, it } from 'vitest';

import { PAGE_ARTICLE_MEASURE, PAGE_BLOCK_GUTTER, PAGE_COLUMN_WIDTH } from '@/const/layoutTokens';

describe('page column', () => {
  it('reserves the editor block gutter it copies', () => {
    expect(PAGE_BLOCK_GUTTER).toBe(DEFAULT_BLOCK_ANCHOR_PADDING);
  });

  // @lobehub/editor switches a document to the article layout at a 720px editor.
  it('leaves the editor at least the article width', () => {
    const editorWidth = PAGE_COLUMN_WIDTH - 2 * DEFAULT_BLOCK_ANCHOR_PADDING - 2 * 16;

    expect(editorWidth).toBe(PAGE_ARTICLE_MEASURE);
    expect(editorWidth).toBeGreaterThanOrEqual(720);
  });
});
