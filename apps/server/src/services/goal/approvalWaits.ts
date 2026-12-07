import type { GoalApprovalWait, GoalGraphNode, GoalGraphSnapshot } from '@lobechat/types';

import { MessageModel } from '@/database/models/message';
import { TaskTopicModel } from '@/database/models/taskTopic';
import type { LobeChatDatabase } from '@/database/type';

/**
 * Active task nodes whose running run is parked on a human approval, by node id.
 *
 * The run keeps its lease and its node stays `active`, so heartbeats and node
 * status alone show it as healthy for as long as the card sits unanswered. The
 * pending marker lives on the tool message, so one read over the running topics
 * covers every runtime. Shared by the goal page and the planning turn so both
 * name the same wait.
 */
export const findApprovalWaits = async (
  db: LobeChatDatabase,
  userId: string,
  workspaceId: string | undefined,
  graph: GoalGraphSnapshot,
): Promise<Record<string, GoalApprovalWait> | undefined> => {
  const activeTasks = graph.nodes.filter(
    (node): node is GoalGraphNode & { taskId: string } =>
      node.kind === 'task' && node.status === 'active' && !!node.taskId,
  );
  if (activeTasks.length === 0) return undefined;

  const nodeByTaskId = new Map(activeTasks.map((node) => [node.taskId, node.id]));
  const running = await new TaskTopicModel(db, userId, workspaceId).findRunningByTaskIds(
    activeTasks.map((node) => node.taskId),
  );
  const nodeByTopicId = new Map<string, string>();
  for (const topic of running) {
    const nodeId = topic.taskId ? nodeByTaskId.get(topic.taskId) : undefined;
    if (nodeId && topic.topicId) nodeByTopicId.set(topic.topicId, nodeId);
  }
  if (nodeByTopicId.size === 0) return undefined;

  const pending = await new MessageModel(
    db,
    userId,
    workspaceId,
  ).listPendingInterventionsByTopicIds([...nodeByTopicId.keys()]);

  const waits: Record<string, GoalApprovalWait> = {};
  // Oldest first: the wait is dated from the first unanswered card.
  for (const row of pending) {
    const nodeId = nodeByTopicId.get(row.topicId);
    if (!nodeId || waits[nodeId]) continue;
    waits[nodeId] = {
      ...(row.agentId && { agentId: row.agentId }),
      label: [row.identifier, row.apiName].filter(Boolean).join(' · '),
      messageId: row.messageId,
      since: row.createdAt,
      topicId: row.topicId,
    };
  }

  return Object.keys(waits).length > 0 ? waits : undefined;
};
