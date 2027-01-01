import { $createParagraphNode, $createTextNode, $getRoot, type LexicalEditor } from 'lexical';

import { closeHomeDraft, watchHomeDraft } from '@/spa/homeDraft';

// Home can be mounted behind another page. Only the resolved home route
// releases the one-shot draft, and only a mounted editor may claim it.
export const attachHomeDraft = (editor: LexicalEditor) => {
  const watch = watchHomeDraft((input) => {
    const root = editor.getRootElement();
    if (!root?.isConnected) return;
    const focused = document.activeElement === input;
    // Lexical cannot set a DOM selection inside an inert tree. Focus first:
    // calling focus() after the update collapses the restored selection.
    const app = document.getElementById('root');
    if (app) app.inert = false;
    if (focused) root.focus({ preventScroll: true });
    // Browser selection may already belong to the mounting contenteditable.
    // Once blurred the textarea reports its own stored range again.
    const { value, selectionStart, selectionEnd, selectionDirection } = input;
    const backwards = selectionDirection === 'backward';
    if (value) {
      // Insert untrusted text literally. A paste here is never a Markdown
      // import, command, attachment or request to send.
      editor.update(
        () => {
          const node = $createTextNode(value);
          const documentRoot = $getRoot();
          if (!documentRoot.getTextContent()) documentRoot.clear();
          documentRoot.append($createParagraphNode().append(node));
          if (focused)
            node.select(
              backwards ? selectionEnd : selectionStart,
              backwards ? selectionStart : selectionEnd,
            );
        },
        { discrete: true },
      );
    }
    closeHomeDraft();
  });
  if (!watch) return;
  const unregister = editor.registerRootListener(watch.schedule);
  return () => {
    unregister();
    watch.detach();
  };
};
