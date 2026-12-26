import { AttachmentsExecutionRuntime } from '@lobechat/builtin-tool-attachments/executionRuntime';
import { AttachmentsExecutor } from '@lobechat/builtin-tool-attachments/executor';

import { ragService } from '@/services/rag';
import { getAgentStoreState } from '@/store/agent';

export const attachmentsExecutor = new AttachmentsExecutor((ctx) => {
  const agentId = ctx.groupId && ctx.subAgentId ? ctx.subAgentId : ctx.agentId;
  return new AttachmentsExecutionRuntime({
    getFileContents: async (fileIds, signal) => {
      // The reader can initiate its own parse. Respect the send's pending work and denials.
      for (const fileId of fileIds) {
        const error = getAgentStoreState().getKnowledgeFileReadError(agentId, fileId);
        if (error) throw new Error(error);
      }
      return ragService.getFileContents(fileIds, signal);
    },
  });
});
