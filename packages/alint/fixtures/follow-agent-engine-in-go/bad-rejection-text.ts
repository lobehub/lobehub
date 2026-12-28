// @ts-nocheck — alint calibration fixture, not production code.
import { MessageModel } from '@/database/models/message';

/** Stores the user's decision on the tool call a run waits for, then resumes the run. */
export const resumeAfterRejection = async (ctx, { reason, toolMessageId }) => {
  const messages = new MessageModel(ctx.db, ctx.userId, ctx.workspaceId);
  // alint-expect
  const content = reason ? `The user refused this call: ${reason}` : 'The user refused this call.';
  await messages.updateToolMessage(toolMessageId, { content });

  return { toolMessageId };
};
