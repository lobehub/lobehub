// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';

import { PAGE_BLOCK_GUTTER, PAGE_COLUMN_WIDTH } from '@/const/layoutTokens';

import PageEditorSkeleton from './PageEditor';

describe('PageEditorSkeleton', () => {
  // The loaded page body sits in a PAGE_COLUMN_WIDTH column; a skeleton in the
  // wider conversation column made the title and first lines jump inward when
  // the editor replaced it.
  it('lays the body out in the page column the loaded editor uses', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    act(() => root.render(createElement(PageEditorSkeleton, { chrome: 'body' })));

    // Flexbox carries width and padding as custom properties.
    const column = [...host.querySelectorAll<HTMLElement>('*')].find((el) =>
      el.style.getPropertyValue('--lobe-flex-width').startsWith('min('),
    );
    expect(column?.style.getPropertyValue('--lobe-flex-width')).toBe(
      `min(${PAGE_COLUMN_WIDTH}px, 100%)`,
    );
    expect(column?.style.getPropertyValue('--lobe-flex-padding-inline')).toBe(
      `${16 + PAGE_BLOCK_GUTTER}px`,
    );
    act(() => root.unmount());
  });
});
