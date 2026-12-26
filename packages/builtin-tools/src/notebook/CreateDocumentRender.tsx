'use client';

import { CreateDocument } from '@lobechat/builtin-tool-agent-documents/client';
import type { BuiltinRenderProps } from '@lobechat/types';
import { memo } from 'react';

import type { CreateDocumentArgs, CreateDocumentState } from './types';

const CreateDocumentRender = memo<BuiltinRenderProps<CreateDocumentArgs, CreateDocumentState>>(
  ({ pluginState }) => {
    const { document } = pluginState || {};
    if (!document) return null;

    return (
      <CreateDocument
        args={{ content: document.content, title: document.title }}
        pluginState={{ documentId: document.id }}
      />
    );
  },
);

CreateDocumentRender.displayName = 'NotebookCreateDocumentRender';

export default CreateDocumentRender;
