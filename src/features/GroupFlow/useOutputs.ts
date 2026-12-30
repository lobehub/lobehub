import type {
  FlowMemberResult,
  FlowRun,
  FlowStepRun,
} from '@lobechat/builtin-tool-group-management';

export interface FlowOutput {
  attempt: number;
  isSuperseded: boolean;
  item: FlowStepRun;
  member: FlowMemberResult;
  stepNumber: number;
}

/** Everything handed in during a run, newest first. */
export const listOutputs = (run: FlowRun): FlowOutput[] =>
  run.steps
    .flatMap((item, index) =>
      item.executions.flatMap((execution) =>
        execution.members
          .filter((member) => member.status === 'completed' && member.content.trim())
          .map((member) => ({
            attempt: execution.attempt,
            isSuperseded: !item.members.some((kept) => kept.messageId === member.messageId),
            item,
            member,
            stepNumber: index + 1,
          })),
      ),
    )
    .sort((a, b) => (b.member.endedAt ?? 0) - (a.member.endedAt ?? 0));

export const countOutputs = (run: FlowRun): number => listOutputs(run).length;

/**
 * What the user wants to read first: the newest work, not a check of it. Of
 * what was made side by side, the part of the member named first.
 */
export const pickMainOutput = (outputs: FlowOutput[]): FlowOutput | undefined => {
  const newest = outputs.find((output) => !output.item.step.passCriteria && !output.isSuperseded);
  if (!newest) return outputs[0];
  const { attempt, item } = newest;
  const order = item.step.agentIds ?? [];
  return outputs
    .filter((output) => output.item === item && output.attempt === attempt)
    .toSorted((a, b) => order.indexOf(a.member.agentId) - order.indexOf(b.member.agentId))[0];
};
