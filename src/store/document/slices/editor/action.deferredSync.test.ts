import type { IEditor } from '@lobehub/editor';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { documentService } from '@/services/document';

import { useDocumentStore } from '../../store';

vi.mock('@/services/document', () => ({
  documentService: {
    getDocumentById: vi.fn(),
    updateDocument: vi.fn(),
  },
}));
vi.mock('@/services/notebook', () => ({ notebookService: {} }));

const body = (text: string) => ({
  root: { children: [{ children: [{ text, type: 'text' }], type: 'paragraph' }], type: 'root' },
});
const textOf = (data: unknown) =>
  (data as ReturnType<typeof body>).root.children[0].children[0].text;

/**
 * A text editor: typing appends to its body, `setDocument` replaces it the way
 * a reload of the stored body does, and every export is a fresh object.
 */
const createTypingEditor = (initial: string) => {
  let text = initial;
  const spy = {
    getDocument: vi.fn((format: string): unknown => (format === 'json' ? body(text) : text)),
    setDocument: vi.fn((_format: string, data: unknown) => {
      text = textOf(typeof data === 'string' ? JSON.parse(data) : data);
    }),
  };
  return {
    editor: spy as unknown as IEditor,
    spy,
    text: () => text,
    type: (chars: string) => {
      text += chars;
      useDocumentStore.getState().markEditorChanged();
    },
  };
};

const seed = (
  id: string,
  text: string,
  editor: IEditor,
  overrides: { autoSave?: boolean } = {},
) => {
  useDocumentStore.getState().initDocumentWithEditor({
    autoSave: overrides.autoSave ?? true,
    content: text,
    documentId: id,
    editor,
    editorData: body(text),
    sourceType: 'page',
    updatedAt: new Date('2026-12-24T00:00:00Z'),
  });
};

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

const savedRow = (seconds: number) => ({
  historyAppended: false,
  id: 'doc',
  updatedAt: `2026-12-24T00:00:${String(seconds).padStart(2, '0')}Z`,
});

beforeEach(() => {
  vi.useFakeTimers();
  useDocumentStore.setState({
    activeDocumentId: undefined,
    documentDetailMap: {},
    documents: {},
    editor: undefined,
  });
  vi.mocked(documentService.updateDocument).mockReset().mockResolvedValue(savedRow(1));
});

afterEach(() => {
  // The store outlives each test: drop what it still schedules for the page.
  for (const id of Object.keys(useDocumentStore.getState().documents)) {
    useDocumentStore.getState().discardEditorSync(id);
    useDocumentStore.getState().cancelDebouncedSave(id);
  }
  vi.useRealTimers();
});

describe('deferred editor sync', () => {
  it('marks the page dirty on a keystroke without reading the editor', async () => {
    const { editor, spy, type } = createTypingEditor('A');
    seed('doc', 'A', editor);
    await useDocumentStore.getState().onEditorInit(editor, 'doc');
    spy.getDocument.mockClear();
    const setState = vi.spyOn(useDocumentStore, 'setState');

    for (const char of 'typing forty characters on a long page..') type(char);

    expect(spy.getDocument).not.toHaveBeenCalled();
    expect(useDocumentStore.getState().documents.doc.isDirty).toBe(true);
    expect(useDocumentStore.getState().isEditorAhead('doc')).toBe(true);
    // Only the first keystroke changes the store.
    expect(setState.mock.calls.length).toBeLessThanOrEqual(1);
    setState.mockRestore();
  });

  it('reads the editor once, when the autosave sends it', async () => {
    const { editor, spy, type } = createTypingEditor('A');
    seed('doc', 'A', editor);
    await useDocumentStore.getState().onEditorInit(editor, 'doc');
    spy.getDocument.mockClear();

    type('B');
    type('C');
    await vi.runAllTimersAsync();

    expect(documentService.updateDocument).toHaveBeenCalledTimes(1);
    expect(documentService.updateDocument).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'ABC', editorData: JSON.stringify(body('ABC')) }),
    );
    expect(spy.getDocument.mock.calls.map(([format]) => format).sort()).toEqual([
      'json',
      'markdown',
    ]);
    expect(useDocumentStore.getState().documents.doc).toMatchObject({
      content: 'ABC',
      isDirty: false,
    });
  });

  it('clears the dirty flag without saving when the edit left the tree as it was', async () => {
    const { editor } = createTypingEditor('A');
    seed('doc', 'A', editor);
    await useDocumentStore.getState().onEditorInit(editor, 'doc');

    // A format toggled on and off again: nodes were touched, the tree is the same.
    useDocumentStore.getState().markEditorChanged();
    expect(useDocumentStore.getState().documents.doc.isDirty).toBe(true);
    await vi.runAllTimersAsync();

    expect(useDocumentStore.getState().documents.doc.isDirty).toBe(false);
    expect(documentService.updateDocument).not.toHaveBeenCalled();
  });

  it('keeps what was typed while a save was in flight when the stored body is loaded again', async () => {
    const { editor, text, type } = createTypingEditor('A');
    seed('doc', 'A', editor);
    await useDocumentStore.getState().onEditorInit(editor, 'doc');

    type('B');
    const request = deferred<ReturnType<typeof savedRow>>();
    vi.mocked(documentService.updateDocument).mockReturnValueOnce(request.promise as never);
    const saving = useDocumentStore.getState().performSave('doc', undefined, {
      saveSource: 'autosave',
    });

    // The user keeps typing while the body is on its way.
    type('C');
    request.resolve(savedRow(1));
    await saving;

    // The store has not read "C" yet: the page is still dirty and the editor ahead.
    expect(useDocumentStore.getState().documents.doc.isDirty).toBe(true);
    expect(useDocumentStore.getState().isEditorAhead('doc')).toBe(true);

    // The save moved the version, and the canvas loads the stored body again.
    await useDocumentStore.getState().onEditorInit(editor, 'doc');
    expect(text()).toBe('ABC');

    await vi.runAllTimersAsync();
    expect(documentService.updateDocument).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: 'ABC' }),
    );
  });

  it('writes an unread edit into its own document when the editor switches to another', async () => {
    const { editor, type } = createTypingEditor('A');
    seed('B', 'B', editor);
    seed('doc', 'A', editor);
    await useDocumentStore.getState().onEditorInit(editor, 'doc');
    type('!');

    // The canvas moves to B: the store's active document moves before the load.
    useDocumentStore.setState({ activeDocumentId: 'B' });
    await useDocumentStore.getState().onEditorInit(editor, 'B');

    expect(useDocumentStore.getState().documents.doc).toMatchObject({
      content: 'A!',
      isDirty: true,
    });
    expect(useDocumentStore.getState().documents.B.content).toBe('B');
  });

  it('reads an unread edit before reconciling a remote row', async () => {
    const { editor, type } = createTypingEditor('A');
    seed('doc', 'A', editor);
    await useDocumentStore.getState().onEditorInit(editor, 'doc');
    type('B');

    // Another session renamed the page: newer row, same body.
    const outcome = useDocumentStore.getState().reconcileRemote('doc', {
      content: 'A',
      editorData: body('A'),
      updatedAt: new Date('2026-12-24T00:00:09Z'),
    });

    expect(outcome).toBe('rebased');
    expect(useDocumentStore.getState().documents.doc).toMatchObject({
      content: 'AB',
      isDirty: true,
    });
    expect(useDocumentStore.getState().isEditorAhead('doc')).toBe(false);
  });

  it('never sends a second save while one is in flight', async () => {
    const { editor, type } = createTypingEditor('A');
    seed('doc', 'A', editor);
    await useDocumentStore.getState().onEditorInit(editor, 'doc');

    const request = deferred<ReturnType<typeof savedRow>>();
    vi.mocked(documentService.updateDocument).mockReturnValueOnce(request.promise as never);
    type('B');
    await vi.advanceTimersByTimeAsync(1000);
    expect(documentService.updateDocument).toHaveBeenCalledTimes(1);

    // Keep typing past the next autosave deadline while the first save hangs.
    for (let i = 0; i < 12; i += 1) {
      type('x');
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(documentService.updateDocument).toHaveBeenCalledTimes(1);

    request.resolve(savedRow(1));
    await vi.runAllTimersAsync();
    expect(documentService.updateDocument).toHaveBeenCalledTimes(2);
    expect(documentService.updateDocument).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: `AB${'x'.repeat(12)}` }),
    );
  });

  it('reads a room page once the user pauses and never saves it', async () => {
    const { editor, spy, type } = createTypingEditor('A');
    seed('doc', 'A', editor);
    useDocumentStore.getState().setDocumentCollab('doc', true);
    useDocumentStore.setState({ activeDocumentId: 'doc', editor });
    spy.getDocument.mockClear();

    type('B');
    type('C');
    expect(spy.getDocument).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();

    expect(useDocumentStore.getState().documents.doc).toMatchObject({
      content: 'ABC',
      isDirty: false,
    });
    expect(documentService.updateDocument).not.toHaveBeenCalled();
  });

  it('waits longer to autosave a page whose last save was large', async () => {
    const { editor, type } = createTypingEditor('A');
    seed('doc', 'A', editor);
    await useDocumentStore.getState().onEditorInit(editor, 'doc');
    // A first save of a 19 MB body.
    const large = 'x'.repeat(19_000_000);
    useDocumentStore.getState().internal_dispatchDocument({
      id: 'doc',
      type: 'updateDocument',
      value: { content: large, isDirty: true },
    });
    await useDocumentStore.getState().performSave('doc');
    expect(useDocumentStore.getState().getAutoSaveTiming('doc').wait).toBeGreaterThan(9000);
    vi.mocked(documentService.updateDocument).mockClear();

    type('B');
    await vi.advanceTimersByTimeAsync(5000);
    expect(documentService.updateDocument).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(6000);
    expect(documentService.updateDocument).toHaveBeenCalledTimes(1);
  });

  it('waits longer before the first autosave of a long page that has no Markdown yet', async () => {
    const { editor, spy, type } = createTypingEditor('A');
    seed('nomd', '', editor);
    // Exporting the loaded body takes as long as a 12 MB page's does.
    let clock = 0;
    vi.stubGlobal('performance', { now: () => clock });
    spy.getDocument.mockImplementation((format: string): unknown => {
      clock += 200;
      return format === 'json' ? body('A') : 'A';
    });
    await useDocumentStore.getState().onEditorInit(editor, 'nomd');
    vi.unstubAllGlobals();

    expect(useDocumentStore.getState().getAutoSaveTiming('nomd').wait).toBe(6000);
    type('B');
    await vi.advanceTimersByTimeAsync(5000);
    expect(documentService.updateDocument).not.toHaveBeenCalled();
  });

  it('compares a dispatch by reference, without walking any body', () => {
    const { editor } = createTypingEditor('A');
    seed('doc', 'A', editor);
    // A body read again from the editor is a new tree; walking one throws here.
    // (Immer only reads its own symbol on it.)
    const untouchable = new Proxy(body('A'), {
      get: (target, key) => {
        if (typeof key === 'symbol') return Reflect.get(target, key);
        throw new Error('walked the body');
      },
      ownKeys: () => {
        throw new Error('walked the body');
      },
    });

    expect(() =>
      useDocumentStore.getState().internal_dispatchDocument({
        id: 'doc',
        type: 'updateDocument',
        value: { editorData: untouchable },
      }),
    ).not.toThrow();
    expect(useDocumentStore.getState().documents.doc.editorData).toBe(untouchable);

    // Dispatching the values the document already holds leaves the store alone.
    const before = useDocumentStore.getState().documents;
    useDocumentStore.getState().internal_dispatchDocument({
      id: 'doc',
      type: 'updateDocument',
      value: { editorData: untouchable, isDirty: before.doc.isDirty },
    });
    expect(useDocumentStore.getState().documents).toBe(before);
  });

  it('sends unread edits at once when the page asks to flush its save', async () => {
    const { editor, type } = createTypingEditor('A');
    seed('doc', 'A', editor);
    await useDocumentStore.getState().onEditorInit(editor, 'doc');
    type('B');

    useDocumentStore.getState().flushSave('doc');
    await vi.advanceTimersByTimeAsync(0);

    expect(documentService.updateDocument).toHaveBeenCalledTimes(1);
    expect(documentService.updateDocument).toHaveBeenCalledWith(
      expect.objectContaining({ content: 'AB' }),
    );
  });

  it('forgets the timing of a removed document', async () => {
    const { editor } = createTypingEditor('A');
    seed('gone', 'A', editor);
    await useDocumentStore.getState().onEditorInit(editor, 'gone');
    useDocumentStore.getState().internal_dispatchDocument({
      id: 'gone',
      type: 'updateDocument',
      value: { content: 'x'.repeat(19_000_000), isDirty: true },
    });
    await useDocumentStore.getState().performSave('gone');
    expect(useDocumentStore.getState().getAutoSaveTiming('gone').wait).toBeGreaterThan(9000);

    useDocumentStore.getState().internal_dispatchDocument({ id: 'gone', type: 'deleteDocument' });
    // The same id opened again (another workspace, or reopened later) starts over.
    seed('gone', 'A', editor);

    expect(useDocumentStore.getState().getAutoSaveTiming('gone')).toEqual({
      maxWait: 5000,
      wait: 1000,
    });
  });

  it('queues a flush behind a save in flight and sends what was typed meanwhile', async () => {
    const { editor, type } = createTypingEditor('A');
    seed('doc', 'A', editor);
    await useDocumentStore.getState().onEditorInit(editor, 'doc');
    type('B');
    const request = deferred<ReturnType<typeof savedRow>>();
    vi.mocked(documentService.updateDocument).mockReturnValueOnce(request.promise as never);
    await vi.advanceTimersByTimeAsync(1000);
    expect(documentService.updateDocument).toHaveBeenCalledTimes(1);

    // The tab is hidden while that save is on its way.
    type('C');
    useDocumentStore.getState().flushSave('doc');
    await vi.advanceTimersByTimeAsync(0);
    expect(documentService.updateDocument).toHaveBeenCalledTimes(1);

    request.resolve(savedRow(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(documentService.updateDocument).toHaveBeenCalledTimes(2);
    expect(documentService.updateDocument).toHaveBeenLastCalledWith(
      expect.objectContaining({ content: 'ABC' }),
    );
  });

  it('drops the unread edits of a removed document', async () => {
    const { editor, spy, type } = createTypingEditor('A');
    seed('doc', 'A', editor, { autoSave: false });
    await useDocumentStore.getState().onEditorInit(editor, 'doc');
    type('B');
    spy.getDocument.mockClear();

    useDocumentStore.getState().internal_dispatchDocument({ id: 'doc', type: 'deleteDocument' });
    await vi.runAllTimersAsync();

    expect(useDocumentStore.getState().isEditorAhead('doc')).toBe(false);
    expect(spy.getDocument).not.toHaveBeenCalled();
  });
});
