import type { LexicalEditor } from 'lexical';

/**
 * After Lexical removes the last text node, macOS Chromium can still expose
 * the deleted text to the IME. WeType then sends it back inside paired quotes
 * in beforeinput.data. Detach the old range before restoring the same caret.
 * Collapsing the existing selection alone leaves the stale range in place.
 */
export const registerEmptyInputSelection = (editor: LexicalEditor) =>
  editor.registerTextContentListener((text) => {
    if (text || editor.isComposing() || !editor.isEditable()) return;

    const root = editor.getRootElement();
    if (!root || root.ownerDocument.activeElement !== root) return;

    const selection = root.ownerDocument.getSelection();
    if (!selection?.isCollapsed || !selection.anchorNode || !root.contains(selection.anchorNode)) {
      return;
    }

    const { anchorNode, anchorOffset } = selection;
    selection.removeAllRanges();
    selection.collapse(anchorNode, anchorOffset);
  });
