import {
  findReplaced,
  type FlowExecution,
  type FlowRun,
  type FlowStepRun,
} from '@lobechat/builtin-tool-group-management';

/** Who did a step in this run, which is not who the flow names once someone stepped in. */
export const crewOf = ({ members, step }: FlowStepRun): string[] =>
  members.length > 0
    ? [...new Set(members.map((member) => member.agentId))]
    : (step.agentIds ?? []);

/** Whose part a member took over when the step was picked up again. */
export const replacedBy = (run: FlowRun, execution: FlowExecution, agentId: string): string[] => {
  if (!execution.retry) return [];
  const before = run.executions
    .slice(0, run.executions.indexOf(execution))
    .findLast((item) => item.stepId === execution.stepId);
  return findReplaced(before, execution.agentIds, agentId);
};

/** Who took over from a member that did not finish. */
export const successorOf = (
  run: FlowRun,
  execution: FlowExecution,
  agentId: string,
): string | undefined => {
  const next = run.executions
    .slice(run.executions.indexOf(execution) + 1)
    .find((item) => item.stepId === execution.stepId);
  return next?.agentIds.find((id) => replacedBy(run, next, id).includes(agentId));
};
