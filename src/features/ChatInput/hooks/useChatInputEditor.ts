import { type IEditor } from '@lobehub/editor';
import { useMemo } from 'react';

import { useChatInputStore } from '@/features/ChatInput/store';

export interface ChatInputEditor {
  clearContent: () => void;
  focus: () => void;
  getJSONState: () => any;
  getMarkdownContent: () => string;
  instance: IEditor;
  setDocument: (type: string, content: any, options?: Record<string, unknown>) => void;
  setExpand: (expand: boolean) => void;
  setJSONState: (content: any) => void;
  setTemplate: (template: string) => void;
}
export const useChatInputEditor = () => {
  const [
    editor,
    getMarkdownContent,
    getJSONState,
    setExpand,
    setJSONState,
    setDocument,
    setTemplate,
  ] = useChatInputStore((s) => [
    s.editor,
    s.getMarkdownContent,
    s.getJSONState,
    s.setExpand,
    s.setJSONState,
    s.setDocument,
    s.setTemplate,
  ]);

  return useMemo<ChatInputEditor>(
    () => ({
      clearContent: () => {
        editor?.cleanDocument();
      },
      focus: () => {
        editor?.focus();
      },
      getJSONState,
      getMarkdownContent,
      instance: editor!,
      setDocument,
      setExpand,
      setJSONState,
      setTemplate,
    }),
    [editor],
  );
};
