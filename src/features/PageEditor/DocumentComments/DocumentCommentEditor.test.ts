// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import DocumentCommentEditor from './DocumentCommentEditor';

const canvasProps = vi.hoisted(() => [] as Record<string, unknown>[]);

vi.mock('@/features/EditorCanvas', () => ({
  EditorCanvas: (props: Record<string, unknown>) => {
    canvasProps.push(props);
    return null;
  },
}));

vi.mock('@/features/Portal/TopicComments/useWorkspaceCommentMentionOption', () => ({
  useWorkspaceCommentMentionOption: () => undefined,
}));

afterEach(() => {
  cleanup();
  canvasProps.length = 0;
});

describe('DocumentCommentEditor', () => {
  // Comment boxes stay on the chat scale; the document layout would pick a size
  // from the composer's width and the wide-screen setting.
  it('renders the composer on the chat variant', () => {
    render(
      createElement(DocumentCommentEditor, {
        entityId: 'doc-1',
        initialContent: '',
        placeholder: 'Reply',
      }),
    );

    expect(canvasProps.at(-1)?.variant).toBe('chat');
  });
});
