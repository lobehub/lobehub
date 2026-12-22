import { type PptxAsyncEditorProps, PptxEditor } from '@betteroffice/pptx-react';
import { useLayoutEffect, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import type { DeckSaver } from './deckSaver';

interface EditorHostProps extends PptxAsyncEditorProps {
  onCrash: (error: Error) => void;
  saver: DeckSaver;
}

/**
 * Runs the kernel's editor in a React root of its own. Unmounting that editor
 * drops what its autosave has not handed over, so when the panel closes this
 * keeps it alive, off screen, until the last changes are out.
 */
const EditorHost = ({ onCrash, saver, ...props }: EditorHostProps) => {
  const slot = useRef<HTMLDivElement>(null);
  const root = useRef<Root>(undefined);
  const crash = useRef(onCrash);

  useLayoutEffect(() => {
    crash.current = onCrash;
  }, [onCrash]);

  useLayoutEffect(() => {
    const element = globalThis.document.createElement('div');
    element.style.height = '100%';
    slot.current?.append(element);
    const current = createRoot(element, {
      onUncaughtError: (error) =>
        crash.current(error instanceof Error ? error : new Error(String(error))),
    });
    root.current = current;

    return () => {
      root.current = undefined;
      // It must stay in the document: input still on its way waits for a paint.
      const { height, width } = element.getBoundingClientRect();
      element.style.cssText = `position: fixed; top: 0; left: -99999px; width: ${width}px; height: ${height}px; visibility: hidden`;
      element.inert = true;
      globalThis.document.body.append(element);
      // `finishSaving` sends what this collects and reports how it went.
      void saver.collectPending().finally(() => {
        current.unmount();
        element.remove();
        // Collecting made the editor report changes once more; it cannot take that back now.
        saver.setEditing(false);
      });
    };
  }, [saver]);

  useLayoutEffect(() => {
    root.current?.render(<PptxEditor {...props} />);
  });

  return <div ref={slot} style={{ height: '100%' }} />;
};

export default EditorHost;
