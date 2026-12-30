import type { FlowStepRun } from '@lobechat/builtin-tool-group-management';

/** Who did a step in this run, which is not who the flow names once someone stepped in. */
export const crewOf = ({ members, step }: FlowStepRun): string[] =>
  members.length > 0
    ? [...new Set(members.map((member) => member.agentId))]
    : (step.agentIds ?? []);
