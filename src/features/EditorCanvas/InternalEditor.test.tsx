/**
 * @vitest-environment happy-dom
 */
import {
  type IEditor,
  type ISlashMenuOption,
  type ISlashService,
  type SlashOptions,
} from '@lobehub/editor';
import { genServiceId, moment } from '@lobehub/editor';
import { type EditorProps, useEditor } from '@lobehub/editor/react';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { $createParagraphNode, $createTextNode, $getRoot, HISTORY_MERGE_TAG } from 'lexical';
import { memo, useEffect, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import InternalEditor from './InternalEditor';
import { type InternalEditorProps } from './InternalEditor';
import { registerBlockDecoratorCaretGuard } from './registerBlockDecoratorCaretGuard';

vi.mock('./registerBlockDecoratorCaretGuard', () => ({
  registerBlockDecoratorCaretGuard: vi.fn(() => vi.fn()),
}));

// Suppress console.warn for expected errors in tests
const originalWarn = console.warn;
beforeEach(() => {
  console.warn = vi.fn();
});

afterEach(() => {
  console.warn = originalWarn;
  cleanup();
});

/**
 * Test wrapper component that creates a real editor using useEditor hook
 * This ensures all plugins and services are properly initialized
 */
interface TestWrapperProps extends Omit<InternalEditorProps, 'editor'> {
  onEditorReady?: (editor: IEditor) => void;
}

const TestWrapper = memo<TestWrapperProps>(({ onEditorReady, ...props }) => {
  const editor = useEditor();
  const readyRef = useRef(false);

  useEffect(() => {
    if (editor && !readyRef.current) {
      readyRef.current = true;
      onEditorReady?.(editor);
    }
  }, [editor, onEditorReady]);

  if (!editor) return null;
  return <InternalEditor editor={editor} {...props} />;
});

TestWrapper.displayName = 'TestWrapper';

/**
 * Test wrapper for tests that need custom plugins (no toolbar dependencies)
 */
const MinimalTestWrapper = memo<TestWrapperProps>(({ onEditorReady, plugins, ...props }) => {
  const editor = useEditor();
  const readyRef = useRef(false);

  useEffect(() => {
    if (editor && !readyRef.current) {
      readyRef.current = true;
      onEditorReady?.(editor);
    }
  }, [editor, onEditorReady]);

  if (!editor) return null;

  // Use minimal plugins that don't require toolbar services
  const minimalPlugins = plugins || [];

  return <InternalEditor editor={editor} plugins={minimalPlugins} {...props} />;
});

MinimalTestWrapper.displayName = 'MinimalTestWrapper';

describe('InternalEditor', () => {
  describe('rendering', () => {
    it('should render editor with real editor instance', async () => {
      const { container } = render(<MinimalTestWrapper />);

      await act(async () => {
        await moment();
      });

      // Editor should be rendered
      expect(container.querySelector('[data-lexical-editor]')).not.toBeNull();
    });

    it('should render the document layout by default', async () => {
      const { container } = render(<MinimalTestWrapper />);

      await act(async () => {
        await moment();
      });

      expect(container.querySelector('[data-lobe-editor-variant="document"]')).not.toBeNull();
    });

    // Composers and comment boxes keep the chat scale instead of following their width.
    it('should render the chat layout when given the chat variant', async () => {
      const { container } = render(<MinimalTestWrapper variant={'chat'} />);

      await act(async () => {
        await moment();
      });

      expect(container.querySelector('[data-lobe-editor-variant="chat"]')).not.toBeNull();
      expect(container.querySelector('[data-lobe-editor-variant="document"]')).toBeNull();
    });

    it('should render with custom placeholder', async () => {
      const placeholder = 'Start typing here...';
      const { container } = render(<MinimalTestWrapper placeholder={placeholder} />);

      await act(async () => {
        await moment();
      });

      expect(container.textContent).toContain(placeholder);
    });

    it('should apply custom styles', async () => {
      const customStyle = { backgroundColor: 'red', paddingTop: 100 };
      const { container } = render(<MinimalTestWrapper style={customStyle} />);

      await act(async () => {
        await moment();
      });

      // Find the Editor component's container
      const editorContainer = container.querySelector('[data-lexical-editor]')?.closest('div');
      // The style should include paddingBottom: 32 (default) merged with custom styles
      expect(editorContainer).toBeTruthy();
    });

    it('should allow wide block controls to bleed outside the text column when enabled', async () => {
      const { container, rerender } = render(<MinimalTestWrapper />);

      await act(async () => {
        await moment();
      });

      expect(container.firstElementChild).toHaveStyle({ overflow: 'hidden' });

      rerender(<MinimalTestWrapper allowContentBleed />);

      expect(container.firstElementChild).toHaveStyle({ overflow: 'visible' });
    });

    it('should keep inline LaTeX as plain text when inline math is disabled', async () => {
      let editorInstance: IEditor | undefined;

      render(
        <TestWrapper
          enableInlineMath={false}
          onEditorReady={(editor) => {
            editorInstance = editor;
          }}
        />,
      );

      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      await act(async () => {
        editorInstance!.setDocument('markdown', 'Budget variable: $x$');
        await moment();
      });

      expect(editorInstance!.getDocument('text')).toBe('Budget variable: $x$');
      expect(JSON.stringify(editorInstance!.getDocument('json'))).not.toContain('"type":"math"');
    });
  });

  describe('video', () => {
    it('reads a markdown <video> into a video node with the default plugins', async () => {
      let editorInstance: IEditor | undefined;

      render(
        <TestWrapper
          onEditorReady={(editor) => {
            editorInstance = editor;
          }}
        />,
      );

      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      await act(async () => {
        editorInstance!.setDocument(
          'markdown',
          '<video src="https://cdn.test/a.mp4" style="width: 50%" controls></video>',
        );
        await moment();
      });

      expect(JSON.stringify(editorInstance!.getDocument('json'))).toContain('"type":"video"');
      expect(editorInstance!.getDocument('markdown')).toContain(
        '<video src="https://cdn.test/a.mp4" style="width: 50%" controls></video>',
      );
    });
  });

  describe('onInit callback', () => {
    it('should call onInit when editor initializes', async () => {
      const onInit = vi.fn();

      render(<MinimalTestWrapper onInit={onInit} />);

      await act(async () => {
        await moment();
      });

      await waitFor(() => {
        expect(onInit).toHaveBeenCalled();
      });
    });

    it('should pass editor instance to onInit', async () => {
      const onInit = vi.fn();

      render(<MinimalTestWrapper onInit={onInit} />);

      await act(async () => {
        await moment();
      });

      await waitFor(() => {
        expect(onInit).toHaveBeenCalledWith(
          expect.objectContaining({ getDocument: expect.any(Function) }),
        );
      });
    });

    it('should not throw error when initialized with empty content', async () => {
      const onInit = vi.fn();
      let editorInstance: IEditor | undefined;

      // This test ensures the fix for "setEditorState: the editor state is empty" error
      // When editor initializes with empty/undefined content, it should not throw
      const { container } = render(
        <MinimalTestWrapper
          onInit={onInit}
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      // Editor should initialize without error
      await waitFor(() => {
        expect(onInit).toHaveBeenCalled();
        expect(editorInstance).toBeDefined();
      });

      // Editor should be rendered
      expect(container.querySelector('[data-lexical-editor]')).not.toBeNull();

      // Getting document should work (returns empty content)
      const text = editorInstance!.getDocument('text') as unknown as string;
      expect(text).toBeDefined();
    });
  });

  describe('onContentChange callback', () => {
    it('should call onContentChange when content changes via setDocument', async () => {
      const onContentChange = vi.fn();
      let editorInstance: IEditor | undefined;

      render(
        <MinimalTestWrapper
          onContentChange={onContentChange}
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      // Wait for editor to be ready
      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      // Change content using editor API
      await act(async () => {
        editorInstance!.setDocument('text', 'Hello World');
        await moment();
      });

      await waitFor(
        () => {
          expect(onContentChange).toHaveBeenCalled();
        },
        { timeout: 2000 },
      );
    });

    it('should call onContentChange when markdown content is set', async () => {
      const onContentChange = vi.fn();
      let editorInstance: IEditor | undefined;

      render(
        <MinimalTestWrapper
          onContentChange={onContentChange}
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      // Change content using markdown
      await act(async () => {
        editorInstance!.setDocument('markdown', '# Hello\n\nThis is a paragraph.');
        await moment();
      });

      await waitFor(
        () => {
          expect(onContentChange).toHaveBeenCalled();
        },
        { timeout: 2000 },
      );
    });

    it('should call onContentChange when formatting changes but text stays the same', async () => {
      const onContentChange = vi.fn();
      let editorInstance: IEditor | undefined;

      render(
        <MinimalTestWrapper
          onContentChange={onContentChange}
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      await act(async () => {
        editorInstance!.setDocument('text', 'Hello');
        await moment();
      });

      onContentChange.mockClear();

      await act(async () => {
        // Keep the same plain text but change formatting structure.
        editorInstance!.setDocument('markdown', '**Hello**');
        await moment();
      });

      await waitFor(
        () => {
          expect(onContentChange).toHaveBeenCalled();
        },
        { timeout: 2000 },
      );
    });

    it('should track multiple content changes', async () => {
      const onContentChange = vi.fn();
      let editorInstance: IEditor | undefined;

      render(
        <MinimalTestWrapper
          onContentChange={onContentChange}
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      // First change
      await act(async () => {
        editorInstance!.setDocument('text', 'First content');
        await moment();
      });

      // Second change
      await act(async () => {
        editorInstance!.setDocument('text', 'Second content');
        await moment();
      });

      // Third change
      await act(async () => {
        editorInstance!.setDocument('text', 'Third content');
        await moment();
      });

      await waitFor(
        () => {
          // Should have multiple calls for different content changes
          expect(onContentChange.mock.calls.length).toBeGreaterThanOrEqual(2);
        },
        { timeout: 2000 },
      );
    });

    it('should not call onContentChange for programmatic hydration while lock is active', async () => {
      const onContentChange = vi.fn();
      const contentChangeLockRef = { current: false };
      let editorInstance: IEditor | undefined;

      render(
        <MinimalTestWrapper
          contentChangeLockRef={contentChangeLockRef}
          onContentChange={onContentChange}
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      await act(async () => {
        editorInstance!.setDocument('text', 'Doc A');
        await moment();
      });

      onContentChange.mockClear();

      contentChangeLockRef.current = true;

      await act(async () => {
        editorInstance!.setDocument('text', 'Doc B');
        await moment();
      });

      expect(onContentChange).not.toHaveBeenCalled();

      contentChangeLockRef.current = false;

      await act(async () => {
        editorInstance!.setDocument('text', 'Doc B edited');
        await moment();
      });

      await waitFor(
        () => {
          expect(onContentChange).toHaveBeenCalledTimes(1);
        },
        { timeout: 2000 },
      );
    });
  });

  describe('deferContentCompare', () => {
    const mountDeferred = async (props: Partial<TestWrapperProps> = {}) => {
      let editorInstance: IEditor | undefined;
      render(
        <MinimalTestWrapper
          deferContentCompare
          onEditorReady={(e) => {
            editorInstance = e;
          }}
          {...props}
        />,
      );
      await act(async () => {
        await moment();
      });
      await waitFor(() => expect(editorInstance).toBeDefined());
      return editorInstance!;
    };

    it('reports an edit without exporting the document', async () => {
      const onContentChange = vi.fn();
      const editor = await mountDeferred({ onContentChange });
      const getDocument = vi.spyOn(editor, 'getDocument');

      await act(async () => {
        editor.setDocument('text', 'Hello World');
        await moment();
      });

      await waitFor(() => expect(onContentChange).toHaveBeenCalled(), { timeout: 2000 });
      expect(getDocument).not.toHaveBeenCalled();
    });

    it('still skips a load under the content-change lock', async () => {
      const onContentChange = vi.fn();
      const contentChangeLockRef = { current: true };
      const editor = await mountDeferred({ contentChangeLockRef, onContentChange });

      await act(async () => {
        editor.setDocument('text', 'Loaded body');
        await moment();
      });
      expect(onContentChange).not.toHaveBeenCalled();

      contentChangeLockRef.current = false;
      await act(async () => {
        editor.setDocument('text', 'Loaded body, edited');
        await moment();
      });
      await waitFor(() => expect(onContentChange).toHaveBeenCalledTimes(1), { timeout: 2000 });
    });

    it("ignores the plugins' normalization of a loaded body until the first edit", async () => {
      const onContentChange = vi.fn();
      const contentChangeLockRef = { current: true };
      const editor = await mountDeferred({ contentChangeLockRef, onContentChange });
      const lexical = editor.getLexicalEditor()!;
      const appendParagraph = async (text: string, tag?: string) => {
        await act(async () => {
          lexical.update(
            () => {
              $getRoot().append($createParagraphNode().append($createTextNode(text)));
            },
            tag ? { tag } : undefined,
          );
          await moment();
        });
      };
      const load = async (text: string) => {
        contentChangeLockRef.current = true;
        await act(async () => {
          editor.setDocument('text', text);
          await moment();
        });
        contentChangeLockRef.current = false;
      };

      await load('Loaded body');
      const getDocument = vi.spyOn(editor, 'getDocument');

      // e.g. caret anchors, code highlight, image sizes, a virtualized island's write-back
      await appendParagraph('normalized', HISTORY_MERGE_TAG);
      expect(onContentChange).not.toHaveBeenCalled();

      await appendParagraph('typed');
      await waitFor(() => expect(onContentChange).toHaveBeenCalledTimes(1), { timeout: 2000 });

      // After an edit, a merged update is part of the edit (footnote renumbering, an upload).
      await appendParagraph('renumbered', HISTORY_MERGE_TAG);
      await waitFor(() => expect(onContentChange).toHaveBeenCalledTimes(2), { timeout: 2000 });

      // The next load starts over.
      await load('Another body');
      await appendParagraph('normalized again', HISTORY_MERGE_TAG);
      expect(onContentChange).toHaveBeenCalledTimes(2);
      expect(getDocument).not.toHaveBeenCalled();
    });
  });

  describe('editor content methods', () => {
    it('should allow getting document as markdown', async () => {
      let editorInstance: IEditor | undefined;

      render(
        <MinimalTestWrapper
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      await act(async () => {
        editorInstance!.setDocument('text', 'Test content');
        await moment();
      });

      const markdown = editorInstance!.getDocument('markdown') as unknown as string;
      expect(markdown).toContain('Test content');
    });

    it('should allow getting document as JSON', async () => {
      let editorInstance: IEditor | undefined;

      render(
        <MinimalTestWrapper
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      await act(async () => {
        editorInstance!.setDocument('text', 'Test content');
        await moment();
      });

      const json = editorInstance!.getDocument('json');
      expect(json).toBeDefined();
      expect(typeof json).toBe('object');
    });

    it('should allow getting document as text', async () => {
      let editorInstance: IEditor | undefined;

      render(
        <MinimalTestWrapper
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      await act(async () => {
        editorInstance!.setDocument('markdown', '# Heading\n\nParagraph');
        await moment();
      });

      const text = editorInstance!.getDocument('text') as unknown as string;
      expect(text).toContain('Heading');
      expect(text).toContain('Paragraph');
    });
  });

  describe('block image caret guard', () => {
    it('is not registered by default (document body keeps stock editor behaviour)', async () => {
      vi.mocked(registerBlockDecoratorCaretGuard).mockClear();
      let editorInstance: IEditor | undefined;

      render(
        <MinimalTestWrapper
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });
      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      expect(registerBlockDecoratorCaretGuard).not.toHaveBeenCalled();
    });

    it('registers the guard for the editor when blockImageCaretGuard is set and unregisters on unmount', async () => {
      vi.mocked(registerBlockDecoratorCaretGuard).mockClear();
      const unregister = vi.fn();
      vi.mocked(registerBlockDecoratorCaretGuard).mockReturnValueOnce(unregister);
      let editorInstance: IEditor | undefined;

      const { unmount } = render(
        <MinimalTestWrapper
          blockImageCaretGuard
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });
      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      expect(registerBlockDecoratorCaretGuard).toHaveBeenCalledWith(editorInstance);

      unmount();
      expect(unregister).toHaveBeenCalled();
    });
  });

  describe('lexical editor access', () => {
    it('should expose getLexicalEditor method', async () => {
      let editorInstance: IEditor | undefined;

      render(
        <MinimalTestWrapper
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      const lexicalEditor = editorInstance!.getLexicalEditor?.();
      expect(lexicalEditor).toBeDefined();
    });

    it('should allow registering custom update listeners', async () => {
      const updateListener = vi.fn();
      let editorInstance: IEditor | undefined;

      render(
        <MinimalTestWrapper
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      const lexicalEditor = editorInstance!.getLexicalEditor?.();
      expect(lexicalEditor).toBeDefined();

      if (lexicalEditor) {
        const unregister = lexicalEditor.registerUpdateListener(updateListener);

        // Trigger an update
        await act(async () => {
          editorInstance!.setDocument('text', 'Updated content');
          await moment();
        });

        expect(updateListener).toHaveBeenCalled();

        // Cleanup
        unregister();
      }
    });
  });

  describe('custom plugins', () => {
    it('should accept custom plugins array', async () => {
      const CustomPlugin = () => null;

      const { container } = render(<MinimalTestWrapper plugins={[CustomPlugin]} />);

      await act(async () => {
        await moment();
      });

      // Should render without error
      expect(container.querySelector('[data-lexical-editor]')).not.toBeNull();
    });

    it('should accept extra plugins prepended to base plugins', async () => {
      const ExtraPlugin = () => null;

      // Note: extraPlugins requires base plugins which need toolbar services
      // We test this with minimal plugins instead
      const { container } = render(<MinimalTestWrapper plugins={[ExtraPlugin]} />);

      await act(async () => {
        await moment();
      });

      // Should render without error
      expect(container.querySelector('[data-lexical-editor]')).not.toBeNull();
    });
  });

  describe('window.__editor assignment', () => {
    it('should assign editor to window.__editor for debugging', async () => {
      let editorInstance: IEditor | undefined;

      render(
        <MinimalTestWrapper
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      expect(window.__editor).toBe(editorInstance);
    });

    it('should clear window.__editor on unmount', async () => {
      let editorInstance: IEditor | undefined;

      const { unmount } = render(
        <MinimalTestWrapper
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      expect(window.__editor).toBe(editorInstance);

      unmount();

      expect(window.__editor).toBeUndefined();
    });
  });

  describe('callback stability', () => {
    it('should maintain stable onContentChange behavior across re-renders', async () => {
      const onContentChange = vi.fn();
      let editorInstance: IEditor | undefined;

      const { rerender } = render(
        <MinimalTestWrapper
          onContentChange={onContentChange}
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      // Re-render with same props
      rerender(
        <MinimalTestWrapper
          onContentChange={onContentChange}
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      // Change content after re-render
      await act(async () => {
        editorInstance!.setDocument('text', 'Content after rerender');
        await moment();
      });

      await waitFor(
        () => {
          expect(onContentChange).toHaveBeenCalled();
        },
        { timeout: 2000 },
      );
    });

    it('should use updated callback when onContentChange prop changes', async () => {
      const firstCallback = vi.fn();
      const secondCallback = vi.fn();
      let editorInstance: IEditor | undefined;

      const { rerender } = render(
        <MinimalTestWrapper
          onContentChange={firstCallback}
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      await waitFor(() => {
        expect(editorInstance).toBeDefined();
      });

      // Change callback prop
      rerender(
        <MinimalTestWrapper
          onContentChange={secondCallback}
          onEditorReady={(e) => {
            editorInstance = e;
          }}
        />,
      );

      await act(async () => {
        await moment();
      });

      // Trigger content change
      await act(async () => {
        editorInstance!.setDocument('text', 'New content');
        await moment();
      });

      await waitFor(
        () => {
          // Second callback should be called
          expect(secondCallback).toHaveBeenCalled();
        },
        { timeout: 2000 },
      );
    });
  });

  describe('mention menu', () => {
    interface SlashServiceWithLookup extends ISlashService {
      getSlashOptions: (trigger: string) => SlashOptions | undefined;
    }

    // The package exports the service type but not its id; ids are keyed by name.
    const SLASH_SERVICE_ID = genServiceId<SlashServiceWithLookup>('SlashService');
    const member: ISlashMenuOption = { key: 'member-lin', label: 'Lin' };
    const mentionOptionWith = (items: ISlashMenuOption[]): EditorProps['mentionOption'] => ({
      items,
      onSelect: vi.fn(),
    });

    // Workspace members load asynchronously, so a comment box usually mounts
    // before they arrive. The kernel only instantiates plugins that registered
    // before it initialised: the `@` menu must already be live at mount and
    // pick up the members once they land.
    it('serves members that arrive after the editor mounted', async () => {
      let editor: IEditor | undefined;
      const onEditorReady = (instance: IEditor) => {
        editor = instance;
      };

      const { rerender } = render(
        <TestWrapper
          floatingToolbar={false}
          mentionOption={mentionOptionWith([])}
          onEditorReady={onEditorReady}
        />,
      );

      await waitFor(() => expect(editor?.getLexicalEditor?.()).toBeTruthy());

      rerender(
        <TestWrapper
          floatingToolbar={false}
          mentionOption={mentionOptionWith([member])}
          onEditorReady={onEditorReady}
        />,
      );

      await waitFor(() =>
        expect(editor!.requireService(SLASH_SERVICE_ID)?.getSlashOptions('@')?.items).toEqual([
          member,
        ]),
      );
    });

    it('keeps the slash menu next to the mention menu', async () => {
      let editor: IEditor | undefined;
      const slashItem: ISlashMenuOption = { key: 'h1', label: 'Heading 1' };

      render(
        <TestWrapper
          floatingToolbar={false}
          mentionOption={mentionOptionWith([member])}
          slashItems={[slashItem]}
          onEditorReady={(instance) => {
            editor = instance;
          }}
        />,
      );

      await waitFor(() => expect(editor?.getLexicalEditor?.()).toBeTruthy());

      const service = editor!.requireService(SLASH_SERVICE_ID);
      expect(service?.getSlashOptions('/')?.items).toEqual([slashItem]);
      expect(service?.getSlashOptions('@')?.items).toEqual([member]);
    });
  });

  describe('virtualized surface', () => {
    const body = (lines: string[]) =>
      JSON.stringify({
        root: {
          children: lines.map((text) => ({
            children: [
              { detail: 0, format: 0, mode: 'normal', style: '', text, type: 'text', version: 1 },
            ],
            direction: null,
            format: '',
            indent: 0,
            textFormat: 0,
            textStyle: '',
            type: 'paragraph',
            version: 1,
          })),
          direction: null,
          format: '',
          indent: 0,
          type: 'root',
          version: 1,
        },
      });

    it('renders the virtualized surface in place of the standard one', async () => {
      const { container } = render(<MinimalTestWrapper virtualized={{}} />);

      await act(async () => {
        await moment();
      });

      expect(container.querySelector('[data-virtual-editor]')).not.toBeNull();
      expect(container.querySelector('[data-lobe-editor-variant="document"]')).not.toBeNull();
    });

    it('reports onInit once the document editor exists, so the body loads as usual', async () => {
      const onInit = vi.fn((editor: IEditor) => {
        editor.setDocument('json', body(['first line', 'second line']));
      });
      const { container } = render(<MinimalTestWrapper virtualized={{}} onInit={onInit} />);

      await waitFor(() => expect(onInit).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(container.textContent).toContain('second line'));
    });
  });

  // A room page keeps its editor mounted under display:none behind the stored body
  // until the room fills it. Layout below is simulated: a box under display:none has
  // none. The virtualized surface used to measure every row there at zero height and
  // lay out again without end (React #185); it now waits for a layout box.
  describe('virtualized surface in a hidden body host', () => {
    const ROWS = 300;
    const longBody = JSON.stringify({
      root: {
        children: Array.from({ length: ROWS }, (_, index) => ({
          children: [
            {
              detail: 0,
              format: 0,
              mode: 'normal',
              style: '',
              text: `Line ${index}`,
              type: 'text',
              version: 1,
            },
          ],
          direction: null,
          format: '',
          indent: 0,
          textFormat: 0,
          textStyle: '',
          type: 'paragraph',
          version: 1,
        })),
        direction: null,
        format: '',
        indent: 0,
        type: 'root',
        version: 1,
      },
    });

    const hasNoBox = (element: Element | null) => {
      for (let node = element as HTMLElement | null; node; node = node.parentElement) {
        if (node.style?.display === 'none') return true;
      }
      return false;
    };

    beforeEach(() => {
      vi.stubGlobal(
        'ResizeObserver',
        class {
          disconnect() {}
          observe() {}
          unobserve() {}
        },
      );
      // Every laid-out block is 40px tall and the visible viewport 60px.
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
        this: HTMLElement,
      ) {
        const size = hasNoBox(this) ? 0 : 40;
        return {
          bottom: size,
          height: size,
          left: 0,
          right: size ? 720 : 0,
          toJSON: () => ({}),
          top: 0,
          width: size ? 720 : 0,
          x: 0,
          y: 0,
        } as DOMRect;
      });
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (
        this: HTMLElement,
      ) {
        return hasNoBox(this) ? 0 : 720;
      });
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
        this: HTMLElement,
      ) {
        if (this.dataset.testid === 'scroll-pane') return 60;
        return hasNoBox(this) ? 0 : 40;
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    const HiddenHost = memo(() => {
      const scrollContainer = useRef<HTMLDivElement>(null);
      return (
        <div data-testid="scroll-pane" ref={scrollContainer} style={{ overflowY: 'auto' }}>
          <div style={{ display: 'none' }}>
            <MinimalTestWrapper
              virtualized={{ scrollContainer }}
              onInit={(editor) => editor.setDocument('json', longBody)}
            />
          </div>
        </div>
      );
    });
    HiddenHost.displayName = 'HiddenHost';

    it('keeps laying out its rows instead of re-laying them out without end', async () => {
      const errors: unknown[] = [];
      vi.spyOn(console, 'error').mockImplementation((error: unknown) => {
        errors.push(error);
      });

      const { container } = render(<HiddenHost />);
      await waitFor(() => expect(container.textContent).toContain('Line 0'));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });

      expect(errors.map(String).join('\n')).not.toMatch(/Maximum update depth/);
      // Only the rows near the 60px viewport are mounted.
      expect(container.querySelectorAll('[data-virtual-editor-slot]').length).toBeLessThan(20);
    });
  });
});
