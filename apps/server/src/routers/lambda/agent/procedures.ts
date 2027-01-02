import { REALTIME_USER_TOPICS } from '@lobechat/const';

import { wsCompatProcedure } from '@/business/server/trpc-middlewares/workspaceAuth';
import { AgentModel } from '@/database/models/agent';
import { ChatGroupModel } from '@/database/models/chatGroup';
import { FileModel } from '@/database/models/file';
import { KnowledgeBaseModel } from '@/database/models/knowledgeBase';
import { SessionModel } from '@/database/models/session';
import { serverDatabase } from '@/libs/trpc/lambda/middleware';
import { AgentService } from '@/server/services/agent';
import { EditLockService } from '@/server/services/editLock';
import { emitChange, scopeRecipients } from '@/server/services/realtime';

/** Mutations that change nothing an agent read returns: the edit lock and a transfer's topic order. */
const NON_AGENT_WRITES: Record<string, true> = {
  acquireAgentLock: true,
  prioritizeTransferTopic: true,
  releaseAgentLock: true,
};

export const agentProcedure = wsCompatProcedure.use(serverDatabase).use(async (opts) => {
  const { ctx } = opts;
  const wsId = ctx.workspaceId ?? undefined;

  const result = await opts.next({
    ctx: {
      agentModel: new AgentModel(ctx.serverDB, ctx.userId, wsId),
      agentService: new AgentService(ctx.serverDB, ctx.userId, wsId),
      chatGroupModel: new ChatGroupModel(ctx.serverDB, ctx.userId, wsId),
      editLockService: new EditLockService(ctx.userId),
      fileModel: new FileModel(ctx.serverDB, ctx.userId, wsId),
      knowledgeBaseModel: new KnowledgeBaseModel(ctx.serverDB, ctx.userId, wsId),
      sessionModel: new SessionModel(ctx.serverDB, ctx.userId, wsId),
    },
  });
  // Other devices and workspace members may show this agent; tell them to read it again.
  if (result.ok && opts.type === 'mutation' && !NON_AGENT_WRITES[opts.path.split('.').at(-1)!])
    emitChange(
      REALTIME_USER_TOPICS.agents,
      scopeRecipients({ db: ctx.serverDB, userId: ctx.userId, workspaceId: wsId }),
    );
  return result;
});
