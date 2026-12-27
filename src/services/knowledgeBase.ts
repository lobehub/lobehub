import { lambdaClient } from '@/libs/trpc/client';
import {
  handleDocumentCountLimitError,
  revalidateAuthoredDocumentCount,
} from '@/services/document/countLimit';
import { type CreateKnowledgeBaseParams } from '@/types/knowledgeBase';

class KnowledgeBaseService {
  createKnowledgeBase = async (params: CreateKnowledgeBaseParams) => {
    return lambdaClient.knowledgeBase.createKnowledgeBase.mutate(params);
  };

  getKnowledgeBaseList = async (visibility?: 'private' | 'public') => {
    return lambdaClient.knowledgeBase.getKnowledgeBases.query(
      visibility ? { visibility } : undefined,
    );
  };

  getAgentSpaces = async () => {
    return lambdaClient.knowledgeBase.getAgentSpaces.query();
  };

  openAgentSpace = async (agentId: string) => {
    return lambdaClient.knowledgeBase.openAgentSpace.mutate({ agentId });
  };

  getKnowledgeBaseById = async (id: string) => {
    return lambdaClient.knowledgeBase.getKnowledgeBaseById.query({ id });
  };

  updateKnowledgeBaseList = async (id: string, value: any) => {
    return lambdaClient.knowledgeBase.updateKnowledgeBase.mutate({ id, value });
  };

  deleteKnowledgeBase = async (id: string) => {
    return lambdaClient.knowledgeBase.removeKnowledgeBase.mutate({ id });
  };

  transferKnowledgeBase = async (
    id: string,
    targetWorkspaceId: string | null,
    targetVisibility?: 'private' | 'public',
  ) => {
    try {
      const result = await lambdaClient.knowledgeBase.transferKnowledgeBase.mutate({
        id,
        targetVisibility,
        targetWorkspaceId,
      });
      void Promise.resolve(revalidateAuthoredDocumentCount()).catch((error) => {
        console.error(
          '[KnowledgeBaseService] Failed to revalidate authored document count:',
          error,
        );
      });
      return result;
    } catch (error) {
      handleDocumentCountLimitError(error);
      throw error;
    }
  };

  copyKnowledgeBaseToWorkspace = async (
    id: string,
    targetWorkspaceId: string | null,
    targetVisibility?: 'private' | 'public',
  ) => {
    try {
      const result = await lambdaClient.knowledgeBase.copyKnowledgeBaseToWorkspace.mutate({
        id,
        targetVisibility,
        targetWorkspaceId,
      });
      if (targetWorkspaceId === null) {
        void Promise.resolve(revalidateAuthoredDocumentCount()).catch((error) => {
          console.error(
            '[KnowledgeBaseService] Failed to revalidate authored document count:',
            error,
          );
        });
      }
      return result;
    } catch (error) {
      handleDocumentCountLimitError(error);
      throw error;
    }
  };

  publishKnowledgeBaseToWorkspace = async (id: string) => {
    return lambdaClient.knowledgeBase.publishKnowledgeBaseToWorkspace.mutate({ id });
  };

  setKnowledgeBaseVisibility = async (id: string, visibility: 'private' | 'public') => {
    return lambdaClient.knowledgeBase.setKnowledgeBaseVisibility.mutate({ id, visibility });
  };

  addFilesToKnowledgeBase = async (knowledgeBaseId: string, ids: string[]) => {
    return lambdaClient.knowledgeBase.addFilesToKnowledgeBase.mutate({ ids, knowledgeBaseId });
  };

  reorderKnowledgeItems = async (params: {
    knowledgeBaseId: string;
    dragIds: string[];
    targetId: string;
    position: 'before' | 'after';
    parentId: string | null;
    sorter?: 'custom' | 'name' | 'createdAt' | 'size' | 'updatedAt';
    sortType?: 'asc' | 'desc';
  }) => {
    return lambdaClient.knowledgeBase.reorderKnowledgeItems.mutate(params);
  };

  removeFilesFromKnowledgeBase = async (knowledgeBaseId: string, ids: string[]) => {
    return lambdaClient.knowledgeBase.removeFilesFromKnowledgeBase.mutate({ ids, knowledgeBaseId });
  };
}

export const knowledgeBaseService = new KnowledgeBaseService();
