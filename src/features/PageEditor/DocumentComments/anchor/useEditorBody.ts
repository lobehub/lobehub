import type { IEditor } from '@lobehub/editor';
import { debounce } from 'es-toolkit/compat';
import { useEffect, useState } from 'react';

/** Re-resolving on every keystroke is wasted work; the body settles far faster than a reader reacts. */
const BODY_SETTLE_DELAY = 200;
const BODY_SETTLE_MAX_WAIT = 1000;

interface EditorBodyOptions {
  /**
   * Also follow text that changes without an editor update: a code block loads its own editor
   * later and draws only the lines near the viewport.
   */
  watchDom?: boolean;
}

/**
 * The body element plus a revision that ticks whenever its text changes.
 *
 * Anchors are resolved against the rendered DOM, so every content edit
 * invalidates both the flattened text and the painted ranges (Lexical swaps
 * text nodes wholesale rather than mutating them in place).
 */
export const useEditorBody = (editor?: IEditor, { watchDom = false }: EditorBodyOptions = {}) => {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!editor) {
      setElement(null);
      return;
    }

    let disposed = false;
    let unregisterUpdates: (() => void) | undefined;
    let unregisterRoot: (() => void) | undefined;

    const bump = debounce(
      () => {
        if (!disposed) setRevision((current) => current + 1);
      },
      BODY_SETTLE_DELAY,
      { maxWait: BODY_SETTLE_MAX_WAIT },
    );

    const attach = () => {
      if (disposed) return;
      const lexical = editor.getLexicalEditor?.();
      if (!lexical) return;

      // A document switch rebuilds the Lexical editor under the same kernel,
      // so drop the previous registrations before taking new ones.
      unregisterRoot?.();
      unregisterUpdates?.();

      setElement(editor.getRootElement?.() ?? null);
      unregisterRoot = lexical.registerRootListener((root) => {
        if (!disposed) setElement(root ?? null);
      });
      unregisterUpdates = lexical.registerUpdateListener(({ dirtyElements, dirtyLeaves }) => {
        // Caret moves don't change the text, so they can't move an anchor.
        if (dirtyElements.size === 0 && dirtyLeaves.size === 0) return;
        bump();
      });
      // The document may already be hydrated by the time we attach.
      bump();
    };

    // The comment list mounts beside the body, but the body itself only mounts
    // once its content request resolves — a cold document shows a skeleton
    // first. Wait for the kernel's own signal instead of polling for a bounded
    // window and giving up forever on a slow load.
    editor.on('initialized', attach);
    attach();

    return () => {
      disposed = true;
      editor.off('initialized', attach);
      bump.cancel();
      unregisterUpdates?.();
      unregisterRoot?.();
    };
  }, [editor]);

  useEffect(() => {
    if (!element || !watchDom) return;

    const bump = debounce(() => setRevision((current) => current + 1), BODY_SETTLE_DELAY, {
      maxWait: BODY_SETTLE_MAX_WAIT,
    });
    const observer = new MutationObserver(bump);
    observer.observe(element, { characterData: true, childList: true, subtree: true });

    return () => {
      observer.disconnect();
      bump.cancel();
    };
  }, [element, watchDom]);

  return { element, revision };
};
