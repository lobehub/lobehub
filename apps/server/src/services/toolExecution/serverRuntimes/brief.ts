import { BriefIdentifier } from '@lobechat/builtin-tool-brief';
import { formatBriefCreated, formatCheckpointCreated } from '@lobechat/prompts';
import type { BriefDecisionPoint } from '@lobechat/types';
import {
  DEFAULT_BRIEF_ACTIONS,
  normalizeBriefActions,
  normalizeBriefDecisionMetadata,
} from '@lobechat/types';

import { BriefModel } from '@/database/models/brief';
import { MessageModel } from '@/database/models/message';
import { TaskModel } from '@/database/models/task';
import {
  briefSurfaceMetadata,
  isNoChangeBrief,
  readRunBriefSurface,
} from '@/server/services/brief/surface';

import { resolveTaskWorkspaceId } from './resolveWorkspaceScope';
import { type ServerRuntimeRegistration } from './types';

export const briefRuntime: ServerRuntimeRegistration = {
  factory: (context) => {
    if (!context.userId || !context.serverDB) {
      throw new Error('userId and serverDB are required for Brief tool execution');
    }

    const db = context.serverDB;
    const userId = context.userId;
    const { agentId, operationId, taskId, topicId } = context;
    // A present task remains the durable scope anchor even when the pipeline
    // supplied workspaceId; validate both liveness and scope before writes.
    const resolveWs = async () => resolveTaskWorkspaceId(db, taskId, context.workspaceId);

    return {
      createBrief: async (args: {
        actions?: Array<{
          key: string;
          label: string;
          note?: string;
          points?: BriefDecisionPoint[];
          type: string;
        }>;
        draft?: unknown;
        noChange?: boolean;
        points?: unknown;
        priority?: string;
        recommendedAction?: string;
        refs?: unknown;
        suggestion?: string;
        summary: string;
        surfaceId?: string;
        title: string;
        type: string;
      }) => {
        // 'result' briefs are terminal — the UI hardcodes a single approve action
        // and routes it through BriefService.resolve to complete the task. Custom
        // actions on result briefs would be ignored, so reject them at the source.
        const actions =
          args.type === 'result'
            ? null
            : args.actions
              ? normalizeBriefActions(args.actions)
              : DEFAULT_BRIEF_ACTIONS[args.type] || [];

        // Advice, evidence and drafts only mean something on a question.
        const decision =
          args.type === 'decision'
            ? normalizeBriefDecisionMetadata(
                {
                  draft: args.draft,
                  points: args.points,
                  recommendedAction: args.recommendedAction,
                  refs: args.refs,
                  suggestion: args.suggestion,
                },
                (actions ?? []).map(({ key }) => key),
              )
            : undefined;

        const workspaceId = await resolveWs();
        const briefModel = new BriefModel(db, userId, workspaceId);

        const noChange = isNoChangeBrief(args.type, args.noChange);
        const surfaceId = noChange ? undefined : args.surfaceId?.trim();
        const card =
          surfaceId && operationId && topicId
            ? await readRunBriefSurface(new MessageModel(db, userId, workspaceId), {
                operationId,
                surfaceId,
                topicId,
              })
            : undefined;
        if (surfaceId && !card?.ok) {
          const reason = card
            ? `The card "${surfaceId}" cannot go on a brief:\n${card.errors.map((line) => `- ${line}`).join('\n')}`
            : `No card "${surfaceId}" was drawn in this run.`;
          return {
            content: `${reason}\nNo brief was created. Draw the card with lobe-a2ui renderUI and call createBrief again, or leave surfaceId out.`,
            error: { message: reason, type: 'InvalidBriefCard' },
            success: false,
          };
        }
        const metadata = {
          ...(decision && { decision }),
          ...briefSurfaceMetadata(noChange, card?.ok ? card.surface : undefined),
        };
        const priority = noChange ? 'info' : args.priority || 'info';

        const brief = await briefModel.create({
          actions,
          agentId,
          ...(Object.keys(metadata).length > 0 && { metadata }),
          priority,
          summary: args.summary,
          taskId,
          title: args.title,
          type: args.type,
        });

        return {
          content: formatBriefCreated({
            id: brief.id,
            priority,
            summary: args.summary,
            title: args.title,
            type: args.type,
          }),
          success: true,
        };
      },

      requestCheckpoint: async (args: { reason: string }) => {
        const workspaceId = await resolveWs();
        const briefModel = new BriefModel(db, userId, workspaceId);
        const taskModel = new TaskModel(db, userId, workspaceId);

        if (taskId) {
          await taskModel.updateStatus(taskId, 'paused');
        }

        await briefModel.create({
          agentId,
          priority: 'normal',
          summary: args.reason,
          taskId,
          title: 'Checkpoint requested',
          type: 'decision',
        });

        return { content: formatCheckpointCreated(args.reason), success: true };
      },
    };
  },
  identifier: BriefIdentifier,
};
