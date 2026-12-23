import { isTodoMutationCall, normalizeTodosState } from '@lobechat/agent-runtime';
import { LobeAgentIdentifier } from '@lobechat/builtin-tool-lobe-agent';
import { AGENT_PLAN_FILE_TYPE } from '@lobechat/const';
import { renderTodoContext } from '@lobechat/context-engine';

import { TopicDocumentModel } from '@/database/models/topicDocument';
import type { StreamModelRequest } from '@/server/modules/AgentLoop/proto/loop_pb';
import type { Plan } from '@/server/modules/AgentLoop/proto/plan_pb';
import { TODO_REMINDER_INTERVAL } from '@/server/modules/AgentRuntime/adapters/serverCallLlmContextBuilder';

import { currentTodos } from './builtinContext';
import { records } from './execution';
import type { Executed } from './execution/toolRequests';
import type { LockedTurn } from './state';

/** The previous engine counts every request and every group of calls as a step.
 * It repeats the list at every tenth of them, and right after a change. */
export async function todoReminder(turn: LockedTurn, input: StreamModelRequest, plan: Plan) {
  const { db, row } = turn;
  const last = input.messages.findLastIndex((message) => message.role !== 'tool');
  const changed = input.messages.slice(last + 1).some(({ name }) => {
    const tool = plan.tools.find((item) => item.name === name);
    return isTodoMutationCall(tool?.namespace, tool?.apiName);
  });
  if (!changed) {
    const executed = await records(db, row.id).get<Executed>('context', 'executed');
    const step = input.iterationNo - 1 + (executed?.data.batches ?? 0);
    if (step % TODO_REMINDER_INTERVAL !== 0) return;
  }
  const items = (await currentTodos(turn)) ?? (await documentTodos(turn, plan));
  if (items) return renderTodoContext({ items, updatedAt: '' }) ?? undefined;
}

/** The plan document mirrors the list for a conversation that no longer has it. */
async function documentTodos({ db, row }: LockedTurn, plan: Plan) {
  if (!row.topicId || !plan.tools.some((tool) => tool.namespace === LobeAgentIdentifier)) return;
  const [document] = await new TopicDocumentModel(
    db,
    row.userId,
    row.workspaceId ?? undefined,
  ).findByTopicId(row.topicId, { type: AGENT_PLAN_FILE_TYPE });
  return normalizeTodosState((document?.metadata as { todos?: unknown } | null)?.todos, '')?.items;
}
