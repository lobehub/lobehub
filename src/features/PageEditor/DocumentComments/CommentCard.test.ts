// @vitest-environment happy-dom
import { moment } from '@lobehub/editor';
import { act, cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CommentContent } from './CommentCard';

const markdownProps = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock('@lobehub/ui', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  Markdown: ({ children, ...props }: Record<string, unknown>) => {
    markdownProps.push(props);
    return children;
  },
}));

const editorData = {
  root: {
    children: [
      {
        children: [
          { detail: 0, format: 0, mode: 'normal', style: '', text: 'hi', type: 'text', version: 1 },
        ],
        direction: null,
        format: '',
        indent: 0,
        type: 'paragraph',
        version: 1,
      },
    ],
    direction: null,
    format: '',
    indent: 0,
    type: 'root',
    version: 1,
  },
};

afterEach(() => {
  cleanup();
  markdownProps.length = 0;
});

// A comment body stays on the chat scale whatever the card's width, so rich and
// Markdown-only comments in one thread read at the same size.
describe('CommentContent', () => {
  it('renders rich comments on the chat variant', async () => {
    const { container } = render(
      createElement(CommentContent, { content: 'hi', editorData: editorData as any }),
    );

    await act(async () => {
      await moment();
    });

    expect(container.querySelector('[data-lobe-editor-variant="chat"]')).not.toBeNull();
  });

  it('renders Markdown-only comments at 14px on the chat variant', () => {
    render(createElement(CommentContent, { content: 'hi', editorData: null }));

    expect(markdownProps.at(-1)).toMatchObject({ fontSize: 14, variant: 'chat' });
  });
});
