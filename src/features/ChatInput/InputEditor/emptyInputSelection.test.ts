import {
  $createParagraphNode,
  $getRoot,
  $selectAll,
  createEditor,
  SKIP_DOM_SELECTION_TAG,
} from 'lexical';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { registerEmptyInputSelection } from './emptyInputSelection';

afterEach(() => {
  vi.restoreAllMocks();
});

function setup() {
  const editor = createEditor({
    onError(error) {
      throw error;
    },
  });
  const root = document.createElement('div');
  root.contentEditable = 'true';
  root.tabIndex = 0;
  document.body.append(root);
  editor.setRootElement(root);
  onTestFinished(() => {
    editor.setRootElement(null);
    root.remove();
  });
  root.focus();
  editor.update(
    () => {
      $getRoot().append($createParagraphNode()).selectEnd().insertText('1');
    },
    { discrete: true },
  );
  const selection = document.getSelection()!;
  // Observe the DOM range left by Lexical's reconciliation, before the plugin runs.
  let reconciledRange: Range | undefined;
  editor.registerTextContentListener(() => {
    reconciledRange = selection.getRangeAt(0);
  });
  const unregister = registerEmptyInputSelection(editor);
  const clear = () => editor.update(() => $selectAll().removeText(), { discrete: true });

  return { clear, editor, getReconciledRange: () => reconciledRange, root, selection, unregister };
}

it('replaces the native range after deleting the last character and keeps the caret in place', () => {
  const { clear, getReconciledRange, root, selection } = setup();
  clear();
  expect(root.textContent).toBe('');
  expect(getReconciledRange()).toBeDefined();
  expect(selection.getRangeAt(0)).not.toBe(getReconciledRange());
  expect(selection.anchorNode).toBe(root.firstChild);
  expect(selection.anchorOffset).toBe(0);
  expect(selection.isCollapsed).toBe(true);
});

it('leaves non-empty edits alone', () => {
  const { editor, selection, getReconciledRange } = setup();
  editor.update(() => $getRoot().selectEnd().insertText('2'), { discrete: true });
  expect(selection.getRangeAt(0)).toBe(getReconciledRange());
});

it('leaves an active composition alone', () => {
  const { clear, editor, selection, getReconciledRange } = setup();
  vi.spyOn(editor, 'isComposing').mockReturnValue(true);
  clear();
  expect(selection.getRangeAt(0)).toBe(getReconciledRange());
});

it('stops refreshing the selection after unmount', () => {
  const { clear, selection, getReconciledRange, unregister } = setup();
  unregister();
  clear();
  expect(selection.getRangeAt(0)).toBe(getReconciledRange());
});

it('does not disturb a selection outside the editor when the draft is cleared', () => {
  const { editor, selection } = setup();
  const other = document.createElement('div');
  other.tabIndex = 0;
  other.textContent = 'keep this selection';
  document.body.append(other);
  onTestFinished(() => other.remove());
  other.focus();
  selection.selectAllChildren(other);
  const range = selection.getRangeAt(0);

  editor.update(() => $selectAll().removeText(), { discrete: true, tag: SKIP_DOM_SELECTION_TAG });

  expect(document.activeElement).toBe(other);
  expect(selection.getRangeAt(0)).toBe(range);
  expect(selection.toString()).toBe('keep this selection');
});

it('does not reset a read-only editor', () => {
  const { clear, editor, selection, getReconciledRange } = setup();
  editor.setEditable(false);
  clear();
  expect(selection.getRangeAt(0)).toBe(getReconciledRange());
});
