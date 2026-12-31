import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import DocumentBody from './Body';

vi.mock('@/features/FileViewer/FileDocumentPreview', () => ({
  FileDocumentPreview: ({ fileId }: { fileId?: string | null }) => (
    <div data-file-id={fileId} data-testid="original-file-preview" />
  ),
}));

vi.mock('@lobehub/ui', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;

  return {
    ...actual,
    cssVar: {
      colorBgContainer: 'var(--color-bg-container)',
      colorBorderSecondary: 'var(--color-border-secondary)',
      colorTextSecondary: 'var(--color-text-secondary)',
      fontFamilyCode: 'monospace',
    },
  };
});

vi.mock('@/components/CodeEditorPane', () => ({
  default: ({
    onChange,
    onSave,
    readOnly,
    value,
  }: {
    onChange?: (next: string) => void;
    onSave?: () => void;
    readOnly?: boolean;
    value: string;
  }) => (
    <textarea
      data-testid="highlight-editor"
      readOnly={readOnly}
      value={value}
      onChange={(event) => onChange?.(event.target.value)}
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === 's') {
          event.preventDefault();
          onSave?.();
        }
      }}
    />
  ),
}));

const mockDocumentMeta = vi.hoisted(() => ({
  current: { content: '', filename: 'doc.md' } as {
    content?: string;
    fileId?: string | null;
    sourceType?: string;
    fileType?: string | null;
    filename?: string | null;
    title?: string | null;
  },
}));

const mockDocumentError = vi.hoisted(() => ({ current: undefined as Error | undefined }));
/** The persisted row has been read; `false` = the replica is still hydrating. */
const mockDocumentHydrated = vi.hoisted(() => ({ current: true }));

const mockUpdateDocument = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock('@/services/document', () => ({
  documentService: {
    getDocumentById: vi.fn(),
    updateDocument: mockUpdateDocument,
  },
}));

vi.mock('./Comments/CommentDock', () => ({
  default: () => <div data-testid="comment-dock" />,
}));

vi.mock('./Comments/DocumentComments', () => ({
  default: () => <div data-testid="document-comments" />,
}));

const mockEditors = vi.hoisted(() => ({
  body: undefined as unknown,
  comments: undefined as unknown,
}));

vi.mock('./Comments/PanelComments', () => ({
  PanelCommentsProvider: ({ children, editor }: { children: ReactNode; editor: unknown }) => {
    mockEditors.comments = editor;
    return children;
  },
}));

vi.mock('./EditorCanvas', () => ({
  default: ({ editor, markdown }: { editor: unknown; markdown?: string }) => {
    mockEditors.body = editor;
    return <div data-testid="editor-canvas">{markdown}</div>;
  },
}));

vi.mock('@/features/EditorCanvas/SizeLimitBanner', () => ({
  default: ({ documentId }: { documentId?: string }) => (
    <div data-document-id={documentId} data-testid="size-limit-banner" />
  ),
}));

vi.mock('./TodoList', () => ({
  default: () => <div data-testid="todo-list" />,
}));

const mockTocProps = vi.hoisted(() => ({
  current: undefined as
    | {
        editor: unknown;
        scrollRef: { current: HTMLElement | null };
      }
    | undefined,
}));

vi.mock('@/features/PageEditor/TableOfContents', () => ({
  TOC_RAIL_GUTTER: 32,
  default: (props: NonNullable<typeof mockTocProps.current>) => {
    mockTocProps.current = props;
    return <div data-testid="table-of-contents" />;
  },
}));

vi.mock('@/features/FloatingChatPanel', () => ({
  default: () => <div data-testid="floating-chat-panel" />,
}));

const mockChatState = vi.hoisted(() => ({
  current: {
    activeTopicId: 'topic-1',
    portalStack: [
      {
        agentDocumentId: 'agent-document-1' as string | undefined,
        documentId: 'document-1',
        type: 'document',
      },
    ],
  },
}));

vi.mock('@/store/chat', () => ({
  useChatStore: (selector: any) => selector(mockChatState.current),
}));

const mockAgentState = vi.hoisted(() => ({
  current: {
    activeAgentId: 'agent-1' as string | undefined,
  },
}));

vi.mock('@/store/agent', () => ({
  useAgentStore: (selector: any) => selector(mockAgentState.current),
}));

const mockDocumentState = vi.hoisted(() => ({
  current: {
    documents: {
      'document-1': {},
    },
    internal_dispatchDocument: vi.fn(),
    beginDocumentDetailPatch: vi.fn(() => vi.fn()),
    performSave: vi.fn(),
    updateSkillFrontmatter: vi.fn(),
    // The document's replica entry, as the store's read hook reports it.
    useFetchDocumentDetail: vi.fn(() => ({
      data: mockDocumentMeta.current,
      error: mockDocumentError.current,
      isHydrated: mockDocumentHydrated.current,
      isLoading: mockDocumentMeta.current === undefined && !mockDocumentError.current,
      isValidating: false,
      mutate: vi.fn(),
    })),
  },
}));

vi.mock('@/store/document', () => ({
  useDocumentStore: (selector: any) => selector(mockDocumentState.current),
}));

describe('DocumentBody', () => {
  afterEach(() => {
    mockDocumentError.current = undefined;
    mockDocumentHydrated.current = true;
  });

  it('paints nothing while the persisted document is still being read', () => {
    mockDocumentMeta.current = undefined as never;
    mockDocumentHydrated.current = false;

    const { container } = render(<DocumentBody />);

    expect(container).toBeEmptyDOMElement();
  });

  /** @example A file-backed document previews its upload and keeps the portal actions. */
  it('shows the original upload without mounting either editor', () => {
    // ROOT CAUSE:
    // File-backed documents used the empty content field as an editable document.
    // Selecting a file preview must not mount an editor that could save this empty copy.
    mockDocumentMeta.current = { content: '', fileId: 'file-original', filename: 'source.unknown' };
    render(<DocumentBody />);
    /** @example The original file id reaches the read-only preview. */
    expect(screen.getByTestId('original-file-preview').dataset.fileId).toBe('file-original');
    /** @example Neither editor mounts. */
    expect(screen.queryByTestId('highlight-editor')).toBeNull();
    expect(screen.queryByTestId('editor-canvas')).toBeNull();
    expect(screen.queryByTestId('size-limit-banner')).toBeNull();
  });

  beforeEach(() => {
    mockAgentState.current.activeAgentId = 'agent-1';
    mockChatState.current.portalStack[0].agentDocumentId = 'agent-document-1';
    mockDocumentMeta.current = { content: '', filename: 'doc.md' };
    mockUpdateDocument.mockClear();
    mockDocumentState.current.internal_dispatchDocument.mockClear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('takes comments on a page', () => {
    mockDocumentMeta.current = { content: '# hi', filename: 'note.md' };
    render(<DocumentBody />);

    expect(screen.getByTestId('document-comments')).toBeDefined();
    expect(screen.getByTestId('comment-dock')).toBeDefined();
  });

  it('finds commented text in the editor that shows the page', () => {
    mockDocumentMeta.current = { content: '# Title', filename: 'doc.md' };
    render(<DocumentBody />);

    expect(mockEditors.body).toBeTruthy();
    expect(mockEditors.comments).toBe(mockEditors.body);
  });

  it('opens a source file read-only', () => {
    mockDocumentMeta.current = { content: '{}', filename: 'config.json' };
    render(<DocumentBody />);

    expect(screen.getByTestId('highlight-editor')).toHaveAttribute('readonly');
    expect(screen.queryByTestId('comment-dock')).toBeNull();
  });

  it('keeps the cached document on screen when the background refresh fails', () => {
    mockDocumentMeta.current = { content: 'cached log', filename: 'topic_call.txt' };
    mockDocumentError.current = new Error('Failed to fetch');

    render(<DocumentBody />);

    expect(screen.getByTestId('highlight-editor')).toHaveValue('cached log');
  });

  it('renders highlight editor for non-markdown files', () => {
    mockDocumentMeta.current = { content: 'raw log content', filename: 'topic_call.txt' };

    render(<DocumentBody />);

    expect(screen.getByTestId('highlight-editor')).toHaveValue('raw log content');
    expect(screen.queryByTestId('editor-canvas')).toBeNull();
    expect(screen.getByTestId('size-limit-banner')).toBeDefined();
  });

  it('renders the markdown editor with an outline wired to the portal scroll host', () => {
    mockDocumentMeta.current = { content: '# hi', filename: 'note.md' };

    render(<DocumentBody />);

    expect(screen.getByTestId('editor-canvas')).toBeDefined();
    expect(screen.queryByTestId('highlight-editor')).toBeNull();
    expect(screen.getByTestId('size-limit-banner').dataset.documentId).toBe('document-1');
    expect(screen.getByTestId('table-of-contents')).toBeDefined();
    const canvas = screen.getByTestId('editor-canvas');
    expect(mockTocProps.current?.editor).toBe(mockEditors.body);
    expect(mockTocProps.current?.scrollRef.current).toContainElement(canvas);
  });

  it.each([
    ['highlight', { content: 'raw', filename: 'topic_call.txt' }],
    ['html', { content: '<h1>a</h1><h2>b</h2>', fileType: 'custom/html', filename: 'report' }],
    ['file', { content: '', fileId: 'file-original', filename: 'source.unknown' }],
  ])('does not offer the outline rail in %s mode', (_mode, meta) => {
    mockDocumentMeta.current = meta;

    render(<DocumentBody />);

    expect(screen.queryByTestId('table-of-contents')).toBeNull();
  });

  it('renders an HTML page in a sandboxed frame without mounting either editor', () => {
    mockDocumentMeta.current = {
      content: '<!doctype html><html><body><h1>Goal report</h1></body></html>',
      fileType: 'custom/html',
      filename: 'Goal report',
      title: 'Goal report',
    };

    const { container } = render(<DocumentBody />);

    const frame = container.querySelector('iframe')!;
    expect(frame.getAttribute('srcdoc')).toContain('<h1>Goal report</h1>');
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(screen.queryByTestId('editor-canvas')).toBeNull();
    expect(screen.queryByTestId('size-limit-banner')).toBeNull();
    expect(screen.queryByTestId('highlight-editor')).toBeNull();
  });

  it('reads a Markdown file kept in one code block as its text, with its metadata above', () => {
    mockDocumentMeta.current = {
      content: '```mdx\n---\ntitle: Remote view\n---\n\n# Heading\n```\n',
      filename: 'remote-view.mdx',
    };

    render(<DocumentBody />);

    expect(screen.getByTestId('editor-canvas')).toHaveTextContent('# Heading');
    expect(screen.getByTestId('editor-canvas')).not.toHaveTextContent('Remote view');
    expect(screen.getByText('Remote view')).toBeInTheDocument();
    expect(screen.getByTestId('comment-dock')).toBeInTheDocument();
  });

  it('renders EditorCanvas for notebook documents that have no filename', () => {
    mockDocumentMeta.current = {
      content: '# notes',
      fileType: 'markdown',
      filename: null,
      title: 'Meeting notes',
    };

    render(<DocumentBody />);

    expect(screen.getByTestId('editor-canvas')).toBeDefined();
    expect(screen.queryByTestId('highlight-editor')).toBeNull();
  });
});
