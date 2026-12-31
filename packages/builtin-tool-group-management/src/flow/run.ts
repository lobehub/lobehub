import type {
  GroupFlowHoldReason,
  GroupFlowHoldStamp,
  GroupFlowStep,
  GroupFlowStepStamp,
} from '@lobechat/types';

import type {
  FlowExecution,
  FlowMemberResult,
  FlowRun,
  FlowSourceMessage,
  FlowStepRun,
  FlowStepStatus,
} from './types';
import { mergeVerdicts } from './verdict';

/** Holds the place of a result until there is one. */
const PLACEHOLDER = '...';

const toMemberStatus = (
  status: unknown,
  content: string,
  stopped?: boolean,
): FlowMemberResult['status'] => {
  if (status === 'error') return stopped ? 'stopped' : 'error';
  if (status === 'completed') return 'completed';
  if (content.length > 0 && content !== PLACEHOLDER) return 'completed';
  return 'pending';
};

const readStepStamp = (message: FlowSourceMessage): GroupFlowStepStamp | undefined => {
  const flow = message.pluginState?.flow;
  return flow && typeof flow === 'object' && flow.runId && flow.stepId && Array.isArray(flow.steps)
    ? (flow as GroupFlowStepStamp)
    : undefined;
};

const readHoldStamp = (message: FlowSourceMessage): GroupFlowHoldStamp | undefined => {
  const flow = message.pluginState?.flow;
  return flow && typeof flow === 'object' && flow.runId && flow.hold
    ? (flow as GroupFlowHoldStamp)
    : undefined;
};

const buildExecution = (
  message: FlowSourceMessage,
  stamp: GroupFlowStepStamp,
  anchors: FlowSourceMessage[],
): FlowExecution => {
  const step = stamp.steps.find((item) => item.id === stamp.stepId);
  const agentIds = stamp.agentIds ?? [];
  const state = message.pluginState ?? {};

  const members: FlowMemberResult[] =
    step?.type === 'agents'
      ? agentIds.map((agentId, index) => {
          // A step with a single member writes the result on the tool message itself.
          const source =
            agentIds.length === 1
              ? message
              : anchors.find((anchor) => anchor.memberAnchor?.index === index);
          const content = source?.content ?? '';
          const memberStatus = source
            ? toMemberStatus(source.pluginState?.status, content, source.pluginState?.stopped)
            : 'pending';
          return {
            agentId,
            awaitsApproval: memberStatus === 'pending' && !!source?.awaitsApproval,
            content,
            cost: source?.pluginState?.totalCost,
            endedAt:
              memberStatus === 'pending'
                ? undefined
                : (source?.pluginState?.endedAt ?? source?.updatedAt),
            messageId: source?.id ?? message.id,
            startedAt: source?.createdAt ?? message.createdAt,
            status: memberStatus,
            threadId: source?.pluginState?.threadId,
          };
        })
      : [];

  const status: FlowExecution['status'] =
    step?.type !== 'agents'
      ? 'completed'
      : members.some((member) => member.status === 'pending')
        ? 'pending'
        : members.some((member) => member.status !== 'completed')
          ? 'error'
          : 'completed';

  return {
    agentIds,
    attempt: stamp.attempt,
    cost: members.reduce((sum, member) => sum + (member.cost ?? 0), 0),
    endedAt: status === 'pending' ? undefined : (state.endedAt ?? message.updatedAt),
    id: message.id,
    limitLifted: stamp.limitLifted,
    members,
    note: stamp.note,
    only: stamp.only,
    operationId: stamp.operationId,
    retry: stamp.retry,
    startedAt: message.createdAt,
    status,
    stepId: stamp.stepId,
    steps: stamp.steps,
    verdict:
      step?.passCriteria && step.type === 'agents' && status === 'completed'
        ? mergeVerdicts(members)
        : undefined,
  };
};

/**
 * What counts from a step: everybody's latest delivery. Doing it again may only
 * involve some of its members, so what the others handed in before stays.
 */
const mergeAttemptMembers = (executions: FlowExecution[]): FlowMemberResult[] => {
  const last = executions.at(-1);
  if (!last) return [];
  const byAgent = new Map<string, FlowMemberResult>();
  for (const execution of executions)
    for (const member of execution.members) {
      if (member.status === 'completed' || execution === last) byAgent.set(member.agentId, member);
      else byAgent.delete(member.agentId);
    }
  return [...byAgent.values()];
};

/**
 * Whose part a member took over in this call. Substitutes are named in the order
 * of those who did not finish; the last one takes whatever is left.
 */
export const findReplaced = (
  before: FlowExecution | undefined,
  agentIds: string[],
  agentId: string,
): string[] => {
  const failed = (before?.members ?? [])
    .filter((member) => member.status !== 'completed')
    .map((member) => member.agentId);
  const open = failed.filter((id) => !agentIds.includes(id));
  const substitutes = agentIds.filter((id) => !failed.includes(id));
  const index = substitutes.indexOf(agentId);
  if (index < 0) return [];
  return index === substitutes.length - 1 ? open.slice(index) : open.slice(index, index + 1);
};

const isRunning = (execution: FlowExecution, activeOperation?: boolean) =>
  execution.status === 'pending' && activeOperation !== false;

const isConfirm = (item: FlowStepRun) => item.step.type === 'confirm';

const resolveHold = (
  current: FlowStepRun,
  last: FlowExecution,
): GroupFlowHoldReason | undefined => {
  if (isConfirm(current)) return 'confirm';
  if (last.status === 'error') return 'error';
  if (last.verdict === 'unknown') return 'unclear';
  if (last.verdict === 'fail') {
    const onFail = current.step.onFail;
    if (!onFail || current.rejections > onFail.maxRetries) return 'rejected';
  }
  return undefined;
};

/**
 * The leader sometimes asks the user in its own words instead of calling the
 * confirm step. The question is on screen and the answer is about it, so the
 * run stands at that step all the same.
 */
const readSpokenConfirm = (
  last: FlowExecution,
  replies: FlowSourceMessage[],
  userTimes: number[],
  active?: boolean,
): FlowExecution | undefined => {
  if (last.only || last.status !== 'completed') return;
  if (last.verdict === 'fail' || last.verdict === 'unknown') return;
  const next = last.steps[last.steps.findIndex((step) => step.id === last.stepId) + 1];
  if (next?.type !== 'confirm') return;

  const since = last.endedAt ?? last.startedAt;
  const answeredAt = userTimes.find((time) => time > since);
  // Until it stops, the leader may still call the step.
  if (answeredAt === undefined && active !== false) return;
  const question = replies.findLast(
    (reply) =>
      reply.createdAt >= since &&
      (answeredAt === undefined || reply.createdAt < answeredAt) &&
      !!reply.content?.trim(),
  );
  if (!question) return;
  return {
    agentIds: [],
    attempt: 1,
    cost: 0,
    endedAt: question.createdAt,
    id: question.id,
    limitLifted: last.limitLifted,
    members: [],
    operationId: last.operationId,
    startedAt: question.createdAt,
    status: 'completed',
    stepId: next.id,
    steps: last.steps,
  };
};

export interface DeriveFlowRunsOptions {
  /**
   * Whether the leader is working right now. `false` turns a step that never
   * reported back into a stopped one. Unknown = trust the messages.
   */
  active?: boolean;
  /** Clock for a step that is still going. */
  now?: number;
  /** The flow stops after every step. */
  stepByStep?: boolean;
}

/**
 * Every flow run of a topic, oldest first, read back from its messages. The
 * conversation is the only record of a run: nothing else is stored, so what the
 * user sees and what the leader is held to can not drift apart.
 */
export const deriveFlowRuns = (
  source: FlowSourceMessage[],
  options: DeriveFlowRunsOptions = {},
): FlowRun[] => {
  const messages = source.toSorted((a, b) => a.createdAt - b.createdAt);
  const anchorsByParent = new Map<string, FlowSourceMessage[]>();
  for (const message of messages) {
    if (!message.memberAnchor || !message.parentId) continue;
    const list = anchorsByParent.get(message.parentId) ?? [];
    list.push(message);
    anchorsByParent.set(message.parentId, list);
  }

  const grouped = new Map<
    string,
    {
      executions: FlowExecution[];
      holds: { at: number; stamp: GroupFlowHoldStamp }[];
      ids: string[];
    }
  >();
  for (const message of messages) {
    if (message.role !== 'tool' || message.memberAnchor) continue;
    const stamp = readStepStamp(message);
    const hold = stamp ? undefined : readHoldStamp(message);
    const runId = stamp?.runId ?? hold?.runId;
    if (!runId) continue;

    const entry = grouped.get(runId) ?? { executions: [], holds: [], ids: [] };
    entry.ids.push(message.id);
    if (stamp)
      entry.executions.push(buildExecution(message, stamp, anchorsByParent.get(message.id) ?? []));
    if (hold) entry.holds.push({ at: message.createdAt, stamp: hold });
    grouped.set(runId, entry);
  }

  const userTimes = messages
    .filter((message) => message.role === 'user')
    .map((message) => message.createdAt);
  const replies = messages.filter((message) => message.role === 'assistant');

  const entries = [...grouped.entries()].filter(([, entry]) => entry.executions.length > 0);

  return entries.map(([id, { executions, holds, ids }], runIndex) => {
    const isLatest = runIndex === entries.length - 1;
    const active = isLatest ? options.active : false;
    const spokenConfirm = readSpokenConfirm(executions.at(-1)!, replies, userTimes, active);
    if (spokenConfirm) executions.push(spokenConfirm);
    const last = executions.at(-1)!;
    const now = options.now ?? Date.now();
    const startedAt = executions[0].startedAt;
    const nextRunStart = entries[runIndex + 1]?.[1].executions[0].startedAt;
    const onlyStepId = executions[0].only ? executions[0].stepId : undefined;

    // The leader works on a step of its own after the call returned, until its
    // next call or, for the last one, until it stops writing.
    for (const [index, execution] of executions.entries()) {
      const step = execution.steps.find((item) => item.id === execution.stepId);
      if (step?.type !== 'leader') continue;
      const until = executions[index + 1]?.startedAt ?? nextRunStart ?? Number.POSITIVE_INFINITY;
      const leaderId = messages.find((message) => message.id === execution.id)?.agentId;
      const firstUserAfter = userTimes.find((time) => time > execution.startedAt);
      const written = replies.filter(
        (reply) =>
          reply.createdAt >= execution.startedAt &&
          reply.createdAt < until &&
          (!leaderId || !reply.agentId || reply.agentId === leaderId) &&
          (firstUserAfter === undefined || reply.createdAt < firstUserAfter) &&
          !!reply.content?.trim(),
      );
      const isOpen = execution === last && active !== false;
      if (written.length > 0) {
        execution.endedAt = Math.max(
          ...written.map((reply) => reply.updatedAt ?? reply.createdAt),
          execution.startedAt,
        );
        execution.members = [
          {
            agentId: written.at(-1)!.agentId ?? '',
            content: written.map((reply) => reply.content!.trim()).join('\n\n'),
            endedAt: execution.endedAt,
            messageId: written.at(-1)!.id,
            startedAt: execution.startedAt,
            status: 'completed',
          },
        ];
      }
      if (isOpen && active) execution.status = 'pending';
      else if (written.length === 0 && execution === last)
        execution.status = active === undefined ? 'pending' : 'error';
      if (execution.status === 'pending') execution.endedAt = undefined;
    }

    // The flow may have been edited between two steps; the latest call knows best.
    const steps: FlowStepRun[] = last.steps
      .filter((step) => !onlyStepId || step.id === onlyStepId)
      .map((step) => {
        const own = executions.filter((execution) => execution.stepId === step.id);
        const members = mergeAttemptMembers(own);
        return {
          attempts: own.at(-1)?.attempt ?? 0,
          cost: own.reduce((sum, execution) => sum + execution.cost, 0),
          duration: own.reduce(
            (sum, execution) =>
              step.type === 'confirm'
                ? sum
                : sum +
                  Math.max(
                    0,
                    (execution.endedAt ?? (active === false ? execution.startedAt : now)) -
                      execution.startedAt,
                  ),
            0,
          ),
          executions: own,
          members,
          rejections: own.filter((execution) => execution.verdict === 'fail').length,
          status: 'pending' as FlowStepStatus,
          step,
          verdict: own.at(-1)?.verdict,
        };
      });

    const currentIndex = Math.max(
      0,
      steps.findIndex((item) => item.step.id === last.stepId),
    );
    const current = steps[currentIndex];
    const isLastStep = currentIndex === steps.length - 1;
    const running = isRunning(last, active);
    // Everything was stopped at once: unlike one member, nobody is left to report it.
    const stoppedAt = last.endedAt ?? last.startedAt;
    const stoppedByUser = last.members.some((member) => member.status === 'stopped');
    const isCutOff =
      active === false &&
      (last.status === 'pending' ||
        (stoppedByUser &&
          !replies.some((reply) => reply.createdAt >= stoppedAt && !!reply.content?.trim())));
    const answered = userTimes.some((time) => time > last.startedAt);

    const stepHold =
      !current ||
      last.status === 'pending' ||
      isCutOff ||
      (isLastStep && isConfirm(current) && answered)
        ? undefined
        : resolveHold(current, last);
    // A refused call after the last step means the run stands at a limit or a pause.
    const refused = holds.findLast((item) => item.at >= last.startedAt)?.stamp.hold;
    const finished = isLastStep && !stepHold && last.status === 'completed';
    const hold =
      stepHold ??
      (last.status === 'completed'
        ? (refused ?? (options.stepByStep ? 'stepByStep' : undefined))
        : undefined);

    const status: FlowRun['status'] = running
      ? 'running'
      : finished
        ? 'completed'
        : isLatest && active !== false
          ? 'running'
          : isLatest && hold
            ? 'waiting'
            : 'stopped';

    for (const [index, item] of steps.entries()) {
      if (index === currentIndex) {
        item.status = running
          ? 'running'
          : // The leader is still at it: it hands the part to someone else.
            active && last.status === 'error' && !stoppedByUser
            ? 'running'
            : (isConfirm(item) && !answered) || stepHold === 'unclear'
              ? 'waiting'
              : last.verdict === 'fail'
                ? 'rejected'
                : isCutOff
                  ? 'stopped'
                  : last.status === 'error' || last.status === 'pending'
                    ? 'error'
                    : 'completed';
      } else if (index < currentIndex) {
        item.status = item.executions.length === 0 ? 'skipped' : 'completed';
      } else {
        // Later steps start over once an earlier one is redone.
        item.status = 'pending';
      }
    }

    // What the leader itself spent while leading this run.
    const runEnd = nextRunStart ?? Number.POSITIVE_INFINITY;
    const leaderCost = replies
      .filter((reply) => reply.createdAt >= startedAt && reply.createdAt < runEnd)
      .reduce((sum, reply) => sum + (reply.cost ?? 0), 0);

    return {
      awaitsApproval: status === 'running' && last.members.some((member) => member.awaitsApproval),
      cost: executions.reduce((sum, execution) => sum + execution.cost, 0) + leaderCost,
      currentIndex,
      duration: steps.reduce((sum, item) => sum + item.duration, 0),
      endedAt: running ? undefined : last.endedAt,
      executions,
      hold: status === 'waiting' ? hold : undefined,
      id,
      limitAskedAt: holds.findLast(
        (item) => item.stamp.hold === 'cost' || item.stamp.hold === 'duration',
      )?.at,
      limitLifted: executions.some((execution) => execution.limitLifted),
      messageIds: ids,
      onlyStepId,
      startedAt,
      status,
      steps,
    };
  });
};

export const findStepNumber = (steps: GroupFlowStep[], stepId?: string): number =>
  steps.findIndex((step) => step.id === stepId) + 1;

/**
 * Leave out answers the user replaced by regenerating or editing. `tipId` is a
 * message of the branch in use; whatever hangs off a sibling of its ancestors
 * belongs to another branch.
 */
export const dropAbandonedBranches = <
  T extends Pick<FlowSourceMessage, 'id' | 'parentId' | 'role'>,
>(
  messages: T[],
  tipId?: string,
): T[] => {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const children = new Map<string, T[]>();
  for (const message of messages) {
    if (!message.parentId) continue;
    const list = children.get(message.parentId) ?? [];
    list.push(message);
    children.set(message.parentId, list);
  }

  const abandoned = new Set<string>();
  const visited = new Set<string>();
  for (
    let node = tipId ? byId.get(tipId) : undefined;
    node && !visited.has(node.id);
    node = node.parentId ? byId.get(node.parentId) : undefined
  ) {
    visited.add(node.id);
    if (!node.parentId || node.role === 'tool') continue;
    const role = node.role;
    const nodeId = node.id;
    const queue = (children.get(node.parentId) ?? []).filter(
      (sibling) => sibling.id !== nodeId && sibling.role === role,
    );
    while (queue.length > 0) {
      const sibling = queue.pop()!;
      if (abandoned.has(sibling.id) || visited.has(sibling.id)) continue;
      abandoned.add(sibling.id);
      queue.push(...(children.get(sibling.id) ?? []));
    }
  }
  return messages.filter((message) => !abandoned.has(message.id));
};
