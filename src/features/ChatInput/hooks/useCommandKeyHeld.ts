import { isCommandPressed } from '@lobechat/utils';
import { useEffect, useState } from 'react';

/**
 * Whether Cmd (macOS) / Ctrl (elsewhere) is held down now.
 *
 * Released as well when the window loses focus: the key-up of Cmd+Tab goes to
 * the other app and never reaches this window.
 */
export const useCommandKeyHeld = (): boolean => {
  const [held, setHeld] = useState(false);

  useEffect(() => {
    const sync = (event: KeyboardEvent) => setHeld(isCommandPressed(event));
    const release = () => setHeld(false);

    // Capture: the editor may stop a key event before it bubbles up here.
    window.addEventListener('keydown', sync, true);
    window.addEventListener('keyup', sync, true);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', sync, true);
      window.removeEventListener('keyup', sync, true);
      window.removeEventListener('blur', release);
    };
  }, []);

  return held;
};
