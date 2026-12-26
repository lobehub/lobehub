import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $setCompositionKey,
  COMPOSITION_END_COMMAND,
  createEditor,
} from 'lexical';
import { expect, it, vi } from 'vitest';

it('keeps only the text committed immediately after an IME cancellation', async () => {
  vi.useFakeTimers();
  const editor = createEditor({
    onError: (error) => {
      throw error;
    },
  });
  const root = document.createElement('div');
  document.body.append(root);
  try {
    editor.setRootElement(root);
    editor.update(
      () => {
        const text = $createTextNode('ceshi');
        $getRoot().append($createParagraphNode().append(text));
        text.selectEnd();
        $setCompositionKey(text.getKey());
      },
      { discrete: true },
    );

    // The IME clears the DOM before notifying Lexical that composition was cancelled.
    const composingText = root.querySelector('[data-lexical-text]')?.firstChild;
    if (!composingText) throw new Error('Missing composing text');
    composingText.nodeValue = '';
    editor.update(
      () => {
        editor.dispatchCommand(
          COMPOSITION_END_COMMAND,
          new CompositionEvent('compositionend', { data: '' }),
        );
        const selection = $getSelection();
        if (!$isRangeSelection(selection)) throw new Error('Missing caret after IME cancellation');
        selection.insertText('「');
      },
      { discrete: true },
    );

    const readText = () => editor.getEditorState().read(() => $getRoot().getTextContent());
    expect(readText()).toBe('「');
    // Deferred cleanup must not remove the newly committed text.
    await vi.advanceTimersByTimeAsync(50);
    expect(readText()).toBe('「');
    expect(root.textContent).toBe('「');
  } finally {
    editor.setRootElement(null);
    root.remove();
    vi.useRealTimers();
  }
});
