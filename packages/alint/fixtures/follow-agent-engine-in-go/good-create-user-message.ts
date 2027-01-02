// @ts-nocheck — alint calibration fixture, not production code.
import { MessageModel } from '@/database/models/message';

/** Stores what the user sent, before the run starts. */
export const createUserMessage = async (ctx, params) => {
  const messages = new MessageModel(ctx.db, ctx.userId, ctx.workspaceId);

  return messages.create({
    agentId: params.agentId,
    content: params.prompt,
    metadata: {
      ...(params.botSender ? { botSender: params.botSender } : undefined),
      ...(params.trigger ? { trigger: params.trigger } : undefined),
    },
    parentId: params.parentId,
    role: 'user',
    topicId: params.topicId,
  });
};
