import { stripAssistantReasoningForReplay } from '@lobechat/agent-runtime';
import { resolveHistoryCount } from '@lobechat/mecha';

import type { Plan } from '@/server/modules/AgentLoop/proto/plan_pb';
import { serverMessagesEngine } from '@/server/modules/Mecha/ContextEngineering';

import { projectMessages } from './historyMessages';
import { fileUrls, flattenHistory, readHistoryRows } from './historyRows';
import type { HistorySnapshot } from './historySnapshot';
import { readTurnHistory } from './planProjection';
import { planServices } from './planServices';
import type { SpineSource } from './spineRows';
import type { LockedTurn } from './state';

/** A conversation without the context an agent run adds around it. Used where
 * there is no admitted turn: context previews and a turn with no host sources. */
async function renderHistory(
  turn: SpineSource,
  plan?: Pick<Plan, 'route'>,
  selectedHead?: string,
): Promise<HistorySnapshot> {
  const { db, row, state } = turn;
  const { userId } = row;
  const workspaceId = row.workspaceId ?? undefined;
  const { messageModel } = planServices({ db, userId, workspaceId }, true);
  const rows = await readHistoryRows(
    turn,
    { messageModel, resolveUrl: fileUrls(db, userId, workspaceId) },
    selectedHead,
  );
  if (!rows.length) return { messages: [], rows };
  const route = plan?.route;
  const supports = (name: string) => () => !route || route.capabilities.includes(name);
  const { messages, metadata } = await serverMessagesEngine({
    capabilities: {
      isCanUseAudio: supports('audio'),
      isCanUseFC: supports('tools'),
      isCanUseVideo: supports('video'),
      isCanUseVision: supports('image'),
    },
    enableHistoryCount: state.historyCount !== undefined,
    historyCount: resolveHistoryCount(state.historyCount),
    messages: stripAssistantReasoningForReplay(flattenHistory(rows)),
    model: route?.model ?? '',
    provider: route?.provider ?? '',
  });
  const receiver = row.id ? { id: row.id, startedAt: row.startedAt } : undefined;
  return { ...projectMessages(messages, metadata.sourceMessageIds, rows, receiver), rows };
}

export async function loadSpine(turn: SpineSource, plan?: Plan, selectedHead?: string) {
  return (await renderHistory(turn, plan, selectedHead)).messages;
}

/** The history a turn was admitted with, whatever happened to the
 * conversation since. */
export async function turnHistory(turn: LockedTurn, plan?: Plan) {
  return (await readTurnHistory(turn.db, turn.row.id)) ?? (await renderHistory(turn, plan));
}
