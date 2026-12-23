import { AgentDocumentsIdentifier } from '@lobechat/builtin-tool-agent-documents';
import { nanoid } from '@lobechat/utils';
import { z } from 'zod';

import type { LobeChatDatabase } from '@/database/type';
import { fileEnv } from '@/envs/file';
import { ServerBlobStore } from '@/server/modules/AgentRuntime/adapters/ServerBlobStore';
import { revokedContextSources } from '@/server/services/contextReplay';
import { archiveToolResultIfNeeded } from '@/server/services/toolExecution/archiveToolResult';

import type { HostOperation } from './operation';
import type { ToolRunFacts, ToolStepFacts } from './runtime';

/** `ExecuteToolRequest.identifier` of calls Go makes for itself. */
export const INTERNAL_IDENTIFIER = 'lobehub-internal';

/** Asks for the state of this very moment, so its answer is never kept. */
export const CHECK_SOURCES = 'check_context_sources';

const sourceArguments = z.object({ ids: z.array(z.string()) });
const archiveArguments = z.object({
  /** The device tool whose result is too long. */
  apiName: z.string(),
  content: z.string(),
  identifier: z.string(),
});
const imageArguments = z.object({ data: z.string().min(1), mimeType: z.string().optional() });

export interface InternalCall {
  db: LobeChatDatabase;
  operation: HostOperation;
  request: { apiName: string; argumentsJson: string; toolCallId: string };
  run: ToolRunFacts;
  step: ToolStepFacts;
}

/** The sources of the context that the turn may no longer read. */
export async function checkContextSources({
  db,
  operation,
  request,
  run,
}: Omit<InternalCall, 'step'>) {
  const { ids } = sourceArguments.parse(JSON.parse(request.argumentsJson));
  const revoked = await revokedContextSources(
    {
      agentId: operation.appContext?.editingAgentId ?? operation.agentId ?? undefined,
      db,
      shareVisitor: run.principal?.actor?.shareVisitor,
      topicId: operation.topicId ?? undefined,
      userId: operation.userId,
      workspaceId: operation.workspaceId ?? undefined,
    },
    ids,
  );
  return { content: '', state: { revoked }, success: true };
}

export async function runInternalCall({ db, operation, request, run, step }: InternalCall) {
  const { agentId, topicId, userId } = operation;
  const workspaceId = operation.workspaceId ?? undefined;
  switch (request.apiName) {
    case 'archive_tool_result': {
      const { apiName, content, identifier } = archiveArguments.parse(
        JSON.parse(request.argumentsJson),
      );
      const archived = await archiveToolResultIfNeeded({
        agentId,
        apiName,
        canReadArchive: [...run.tools.enabledIds, ...(step.activatedToolIds ?? [])].includes(
          AgentDocumentsIdentifier,
        ),
        content,
        identifier,
        limit: run.agent?.chatConfig?.toolResultMaxLength,
        serverDB: db,
        toolCallId: request.toolCallId,
        topicId,
        userId,
        workspaceId,
      });
      return { content: archived.content, success: true };
    }
    case 'save_generated_image': {
      const { data, mimeType } = imageArguments.parse(JSON.parse(request.argumentsJson));
      const extension = mimeType?.split('/')[1] || 'png';
      const day = new Date().toISOString().split('T')[0];
      const { fileId, url } = await new ServerBlobStore(db, userId, workspaceId).persistBase64(
        data,
        `${fileEnv.NEXT_PUBLIC_S3_FILE_PATH}/generations/${day}/${nanoid()}.${extension}`,
      );
      return { content: '', state: { fileId, url }, success: true };
    }
    default: {
      throw new Error(`Unknown internal call ${request.apiName}`);
    }
  }
}
