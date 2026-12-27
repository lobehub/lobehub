import { type RefObject, useEffect } from 'react';
import { useLocation } from 'react-router';

/** Navigate to Home with this state to land with the caret in its composer. */
export const FOCUS_HOME_COMPOSER_STATE = { focusHomeComposer: true };

/**
 * Focuses the Home composer when a navigation asks for it. The composer focuses
 * itself when Home comes into view, but not when Home is already the page (or
 * shows its team board), so a request made from there needs this.
 */
export const useFocusHomeComposer = (editorRef: RefObject<{ focus: () => void } | null>) => {
  const { key, state } = useLocation();
  const requested = !!(state as Partial<typeof FOCUS_HOME_COMPOSER_STATE> | null)
    ?.focusHomeComposer;

  // `key` changes with every navigation, so a repeated request focuses again.
  useEffect(() => {
    if (requested) editorRef.current?.focus();
  }, [editorRef, key, requested]);
};
