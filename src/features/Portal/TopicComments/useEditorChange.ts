import type { IEditor } from '@lobehub/editor';
import { useRef } from 'react';

import { useEventCallback } from '@/hooks/useEventCallback';

import { readTopicCommentEditorValue, type TopicCommentEditorValue } from './editorUtils';

/**
 * Handler for the editor's `onChange` that reports each new value once.
 *
 * Use it instead of `onTextChange`: the editor drops the first text change after mounting, and
 * again after every render that passes a new callback, so drafts missed what was typed last.
 */
export const useEditorChange = (onChange?: (value: TopicCommentEditorValue) => void) => {
  const reported = useRef<string>(undefined);

  // `onChange` also fires when only the selection moves, so compare with the last reported value.
  return useEventCallback((editor: IEditor) => {
    const value = readTopicCommentEditorValue(editor);
    const snapshot = JSON.stringify(value);
    if (snapshot === reported.current) return;

    reported.current = snapshot;
    onChange?.(value);
  });
};
