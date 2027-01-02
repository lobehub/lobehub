'use client';

import { useEditor } from '@lobehub/editor/react';
import { type ReactNode } from 'react';
import { memo } from 'react';

import { createStore, Provider } from './store';
import StoreUpdater from './StoreUpdater';
import { type StoreUpdaterProps } from './StoreUpdater';

interface PageEditorProviderProps extends StoreUpdaterProps {
  children: ReactNode;
}

/**
 * Provide necessary methods and state for the page editor
 */
export const PageEditorProvider = memo<PageEditorProviderProps>(
  ({
    children,
    pageId,
    knowledgeBaseId,
    metaReadOnly,
    onDocumentIdChange,
    onEmojiChange,
    onSave,
    onTitleChange,
    onDelete,
    onBack,
    onCollabReset,
    onStartEditing,
    parentId,
    reading,
    title,
    emoji,
  }) => {
    const editor = useEditor();

    return (
      <Provider
        createStore={() =>
          createStore({
            documentId: pageId,
            editor,
            emoji,
            knowledgeBaseId,
            metaReadOnly,
            onBack,
            onCollabReset,
            onDelete,
            onDocumentIdChange,
            onEmojiChange,
            onSave,
            onStartEditing,
            onTitleChange,
            parentId,
            reading,
            title,
          })
        }
      >
        <StoreUpdater
          emoji={emoji}
          knowledgeBaseId={knowledgeBaseId}
          metaReadOnly={metaReadOnly}
          pageId={pageId}
          parentId={parentId}
          reading={reading}
          title={title}
          onBack={onBack}
          onCollabReset={onCollabReset}
          onDelete={onDelete}
          onDocumentIdChange={onDocumentIdChange}
          onEmojiChange={onEmojiChange}
          onSave={onSave}
          onStartEditing={onStartEditing}
          onTitleChange={onTitleChange}
        />
        {children}
      </Provider>
    );
  },
);
