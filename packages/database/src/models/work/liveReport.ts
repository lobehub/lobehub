import type { WorkVisibility } from '@lobechat/types';

import type { WorkContext } from './context';
import { createDisplayWorkAdapter } from './displayWork';
import { truncateSummaryText } from './internal';
import { registerWorkVersion } from './writes';

export const liveReportWorkAdapter = createDisplayWorkAdapter({ type: 'live_report' });

export interface RegisterLiveReportWorkParams {
  agentId?: string | null;
  changeType: 'created' | 'updated';
  description?: string | null;
  latestOkRunId?: string | null;
  messageId?: string | null;
  rootOperationId?: string | null;
  surfaceId: string;
  threadId?: string | null;
  title: string;
  toolCallId?: string | null;
  toolIdentifier: string;
  toolName: string;
  topicId?: string | null;
  visibility?: WorkVisibility;
}

/**
 * Registers or updates a `live_report` Work backed by a `LiveSurface`. Reuses `surfaceId` as
 * `resourceId` so refreshes update the same Work row and refresh its denormalized summary preview.
 */
export const registerLiveReportWork = async (
  ctx: WorkContext,
  params: RegisterLiveReportWorkParams,
) =>
  registerWorkVersion(
    ctx,
    {
      resourceId: params.surfaceId,
      resourceType: 'live_report',
      type: 'live_report',
      userId: ctx.userId,
      visibility: params.visibility ?? 'private',
    },
    {
      agentId: params.agentId,
      changeType: params.changeType,
      messageId: params.messageId,
      rootOperationId: params.rootOperationId,
      threadId: params.threadId,
      toolCallId: params.toolCallId,
      toolIdentifier: params.toolIdentifier,
      toolName: params.toolName,
      topicId: params.topicId,
    },
    () => ({
      display: {
        content: null,
        description: truncateSummaryText(params.description),
        identifier: null,
        title: params.title,
      },
      metadata: {
        liveReport: {
          latestOkRunId: params.latestOkRunId ?? null,
          surfaceId: params.surfaceId,
        },
      },
    }),
  );
