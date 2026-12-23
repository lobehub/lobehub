import { type DocumentType } from '@lobechat/builtin-tool-notebook';
import { type AGENT_PLAN_FILE_TYPE, isCountedAuthoredDocumentFileType } from '@lobechat/const';

import { lambdaClient } from '@/libs/trpc/client';
import {
  handleDocumentCountLimitError,
  revalidateAuthoredDocumentCount,
} from '@/services/document/countLimit';

type ExtendedDocumentType = DocumentType | typeof AGENT_PLAN_FILE_TYPE;

interface CreateDocumentParams {
  content: string;
  description: string;
  metadata?: Record<string, any>;
  source?: string;
  sourceType?: 'file' | 'web' | 'api' | 'topic';
  title: string;
  topicId: string;
  type?: ExtendedDocumentType;
}

interface UpdateDocumentParams {
  append?: boolean;
  content?: string;
  description?: string;
  id: string;
  metadata?: Record<string, any>;
  title?: string;
}

interface ListDocumentsParams {
  topicId: string;
  type?: ExtendedDocumentType;
}

class NotebookService {
  createDocument = async (params: CreateDocumentParams) => {
    try {
      const created = await lambdaClient.notebook.createDocument.mutate(params);
      if (isCountedAuthoredDocumentFileType(params.type ?? 'markdown')) {
        void Promise.resolve(revalidateAuthoredDocumentCount()).catch((error) => {
          console.error('[NotebookService] Failed to revalidate authored document count:', error);
        });
      }
      return created;
    } catch (error) {
      handleDocumentCountLimitError(error);
      throw error;
    }
  };

  updateDocument = async (params: UpdateDocumentParams) => {
    return lambdaClient.notebook.updateDocument.mutate(params);
  };

  getDocument = async (id: string) => {
    return lambdaClient.notebook.getDocument.query({ id });
  };

  listDocuments = async (params: ListDocumentsParams) => {
    return lambdaClient.notebook.listDocuments.query(params);
  };

  deleteDocument = async (id: string) => {
    const result = await lambdaClient.notebook.deleteDocument.mutate({ id });
    void Promise.resolve(revalidateAuthoredDocumentCount()).catch((error) => {
      console.error('[NotebookService] Failed to revalidate authored document count:', error);
    });
    return result;
  };
}

export const notebookService = new NotebookService();
