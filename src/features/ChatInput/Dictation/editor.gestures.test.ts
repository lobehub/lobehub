import type { IEditor } from '@lobehub/editor';
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isElementNode,
  $isRangeSelection,
  createEditor,
} from 'lexical';
import { describe, expect, it, vi } from 'vitest';

import { DICTATION_UPDATE_TAG, LexicalDictationEditor } from './editor';

const createFixture = () => {
  const lexicalEditor = createEditor({
    namespace: 'dictation-gesture-test',
    onError: (e) => {
      throw e;
    },
  });
  const root = document.createElement('div');
  root.contentEditable = 'true';
  document.body.append(root);
  lexicalEditor.setRootElement(root);
  lexicalEditor.update(
    () => {
      const paragraph = $createParagraphNode();
      const text = $createTextNode('draft ');
      paragraph.append(text);
      $getRoot().append(paragraph);
      text.select(6, 6);
    },
    { discrete: true },
  );
  const editor = { getLexicalEditor: () => lexicalEditor } as unknown as IEditor;
  return { adapter: new LexicalDictationEditor(editor), lexicalEditor, root };
};

const readText = (editor: ReturnType<typeof createEditor>) =>
  editor.getEditorState().read(() => $getRoot().getTextContent());

const insertAtCaret = (editor: ReturnType<typeof createEditor>, text: string) =>
  editor.update(
    () => {
      const selection = $getSelection();
      if ($isRangeSelection(selection)) selection.insertText(text);
    },
    { discrete: true },
  );

describe('LexicalDictationEditor gestures', () => {
  it('reports Escape and a primary click into the text while dictating', () => {
    const { adapter, root } = createFixture();
    const onEscape = vi.fn();
    const onPlaceCaret = vi.fn();
    adapter.begin(vi.fn(), { onEscape, onPlaceCaret });

    const escape = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' });
    root.dispatchEvent(escape);
    expect(onEscape).toHaveBeenCalledOnce();
    expect(escape.defaultPrevented).toBe(true);

    root.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 2 }));
    expect(onPlaceCaret).not.toHaveBeenCalled();
    root.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    expect(onPlaceCaret).toHaveBeenCalledOnce();

    adapter.finalize('');
    root.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
    expect(onEscape).toHaveBeenCalledOnce();
  });

  it('keeps a caret the user clicked inside the dictated text', () => {
    const { adapter, lexicalEditor, root } = createFixture();
    adapter.begin(vi.fn(), { onPlaceCaret: vi.fn() });
    adapter.render('hello world');

    root.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
    lexicalEditor.update(() => $getRoot().getAllTextNodes().at(-1)?.select(5, 5), {
      discrete: true,
      tag: DICTATION_UPDATE_TAG,
    });
    adapter.render('hello world again');
    adapter.finalize('hello world again');
    insertAtCaret(lexicalEditor, ',');

    expect(readText(lexicalEditor)).toBe('draft hello, world again');
  });

  it('removes everything a discarded dictation typed', () => {
    const { adapter, lexicalEditor } = createFixture();
    adapter.begin(vi.fn());
    adapter.render('spoken words');
    adapter.finalize('');

    expect(readText(lexicalEditor)).toBe('draft ');
  });

  it('swaps in the polished text only while the dictation is untouched', () => {
    const { adapter, lexicalEditor } = createFixture();
    adapter.begin(vi.fn());
    adapter.render('我想。然后。');
    adapter.finalize('我想。然后。');

    expect(adapter.replaceFinalized('我想。然后。', '我想，然后。')).toBe(true);
    expect(readText(lexicalEditor)).toBe('draft 我想，然后。');
    insertAtCaret(lexicalEditor, 'X');
    expect(readText(lexicalEditor)).toBe('draft 我想，然后。X');

    adapter.begin(vi.fn());
    adapter.render('一。二。');
    adapter.finalize('一。二。');
    lexicalEditor.update(
      () => {
        const paragraph = $getRoot().getFirstChild();
        if ($isElementNode(paragraph)) paragraph.getLastChild()?.remove();
      },
      { discrete: true },
    );
    expect(adapter.replaceFinalized('一。二。', '一，二。')).toBe(false);
  });
});
