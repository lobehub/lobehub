/**
 * @vitest-environment happy-dom
 */
import { render } from '@testing-library/react';
import { createRef } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EditorCanvas } from '@/features/EditorCanvas';

import { PageScrollContainerContext } from '../pageScrollContainer';
import RoomBodyPreview from './RoomBodyPreview';

const previewEditor = { id: 'preview-editor' };
const storedEditorData = { root: { children: [{ type: 'paragraph' }] } };
const longEditorData = {
  root: { children: Array.from({ length: 400 }, () => ({ children: [], type: 'paragraph' })) },
};
const documents = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));

vi.mock('@lobehub/editor/react', () => ({ useEditor: () => previewEditor }));

vi.mock('@/features/EditorCanvas', () => ({
  EditorCanvas: vi.fn(() => null),
}));

vi.mock('@/store/document', () => ({
  useDocumentStore: (selector: (state: unknown) => unknown) =>
    selector({ documentDetailMap: {}, documents: documents.current }),
}));

vi.mock('../store', () => ({
  usePageEditorStore: (selector: (state: unknown) => unknown) => selector({}),
}));

// Long pages virtualize behind the large_document flag.
vi.mock('@/store/serverConfig', () => ({
  serverConfigSelectors: { enableLargeDocument: () => true },
  useServerConfigStore: (selector: (state: unknown) => unknown) => selector({}),
}));

describe('RoomBodyPreview', () => {
  beforeEach(() => {
    vi.mocked(EditorCanvas).mockClear();
    documents.current = {
      'doc-1': { content: 'stored body', editorData: storedEditorData },
      'doc-long': { content: 'long stored body', editorData: longEditorData },
    };
  });

  it('renders the stored body read-only on its own editor', () => {
    render(<RoomBodyPreview documentId="doc-1" placeholder="Type" />);

    expect(vi.mocked(EditorCanvas).mock.lastCall?.[0]).toMatchObject({
      editable: false,
      editor: previewEditor,
      editorData: { content: 'stored body', editorData: storedEditorData },
      entityId: 'doc-1',
      placeholder: 'Type',
    });
    expect(vi.mocked(EditorCanvas).mock.lastCall?.[0].virtualized).toBeUndefined();
  });

  // The standard surface froze a 10 MiB page for minutes before the room answered.
  it('renders a long stored body virtualized against the page scroll pane', () => {
    const scrollContainer = createRef<HTMLDivElement>();
    render(
      <PageScrollContainerContext value={scrollContainer}>
        <RoomBodyPreview documentId="doc-long" />
      </PageScrollContainerContext>,
    );

    expect(vi.mocked(EditorCanvas).mock.lastCall?.[0]).toMatchObject({
      editable: false,
      editorData: { content: 'long stored body', editorData: longEditorData },
      virtualized: { scrollContainer },
    });
  });
});
