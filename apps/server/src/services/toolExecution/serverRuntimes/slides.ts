import { SlidesIdentifier } from '@lobechat/builtin-tool-slides';
import { SlidesExecutionRuntime } from '@lobechat/builtin-tool-slides/executionRuntime';

import { SlidesService } from '@/server/services/slides';

import { resolveContentWorkspaceId } from './resolveWorkspaceScope';
import { type ServerRuntimeRegistration } from './types';

export const slidesRuntime: ServerRuntimeRegistration = {
  factory: async (context) => {
    if (!context.userId || !context.serverDB) {
      throw new Error('userId and serverDB are required for Slides tool execution');
    }

    return new SlidesExecutionRuntime(
      new SlidesService(context.serverDB, {
        agentVisibility: context.agentVisibility,
        run: {
          agentId: context.agentId,
          messageId: context.assistantMessageId,
          rootOperationId: context.rootOperationId ?? context.operationId,
          threadId: context.threadId,
          toolCallId: context.toolCallId,
          topicId: context.topicId,
        },
        userId: context.userId,
        workspaceId: await resolveContentWorkspaceId(context),
      }),
    );
  },
  identifier: SlidesIdentifier,
};
