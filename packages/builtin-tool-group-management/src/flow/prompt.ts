import type { GroupFlow, GroupFlowStep, GroupRunLimits } from '@lobechat/types';

import { findReplaced } from './run';
import type { FlowRun, PlannedFlowStep } from './types';
import { stripVerdict } from './verdict';

/** Enough for a long draft, short enough for a dozen results in one instruction. */
const MAX_RESULT_CHARS = 24_000;

const clip = (text: string) =>
  text.length > MAX_RESULT_CHARS
    ? `${text.slice(0, MAX_RESULT_CHARS)}\n[cut: ${text.length - MAX_RESULT_CHARS} more characters]`
    : text;

/** A result can quote markup back; keep it from closing its own block. */
const encode = (text: string) => text.replaceAll(/<(\/?(?:step_result|user_request))/gi, '&lt;$1');

export type AgentNameResolver = (agentId: string) => string | undefined;

/**
 * What one member is told. Members work in a thread of their own and see
 * nothing of the conversation, so everything they need is in here.
 */
export const buildMemberInstruction = ({
  agentId,
  getName,
  note,
  plan,
  run,
  userRequests,
}: {
  agentId: string;
  getName: AgentNameResolver;
  note?: string;
  plan: PlannedFlowStep;
  run?: FlowRun;
  userRequests: string[];
}): string => {
  const { index, step, steps } = plan;
  const parts: string[] = [
    `You are working on step ${index + 1} of ${steps.length}: "${step.title}".`,
  ];

  if (step.instruction) parts.push(`<what_to_do>\n${step.instruction}\n</what_to_do>`);
  if (plan.agentIds.length > 1) {
    const others = plan.agentIds.filter((id) => id !== agentId).map((id) => getName(id) ?? id);
    parts.push(
      `${others.join(', ')} work on this step at the same time. Do the part that fits your role and leave theirs to them.`,
    );
  }
  const replaced = plan.retry
    ? findReplaced(
        run?.executions.findLast((execution) => execution.stepId === step.id),
        plan.agentIds,
        agentId,
      ).map((id) => getName(id) ?? id)
    : [];
  if (replaced.length > 0)
    parts.push(
      `You take over from ${replaced.join(', ')}, who did not finish. Do exactly the part of this step meant for ${replaced.join(', ')}; the other parts are taken care of.`,
    );
  if (userRequests.length > 0)
    parts.push(
      `<user_request>\n${userRequests.map((text) => encode(text.trim())).join('\n\n')}\n</user_request>`,
    );

  const previous = plan.isNewRun ? undefined : run;
  const visible = (item: GroupFlowStep) =>
    steps.findIndex((other) => other.id === item.id) < index &&
    (!step.inputs || step.inputs.includes(item.id));
  for (const item of previous?.steps ?? []) {
    if (!visible(item.step)) continue;
    for (const member of item.members) {
      if (member.status !== 'completed' || !member.content.trim()) continue;
      const number = steps.findIndex((other) => other.id === item.step.id) + 1;
      parts.push(
        `<step_result step="${number}" title="${item.step.title}" by="${getName(member.agentId) ?? member.agentId}">\n${encode(clip(stripVerdict(member.content)))}\n</step_result>`,
      );
    }
  }

  // Doing it again: show what was delivered and what was wrong with it.
  const own = previous?.steps.find((item) => item.step.id === step.id);
  if (own && own.attempts > 0 && !plan.retry) {
    const mine = own.members.find((member) => member.agentId === agentId && member.content.trim());
    if (mine)
      parts.push(
        `<your_last_version>\n${encode(clip(stripVerdict(mine.content)))}\n</your_last_version>`,
      );
    const last = previous!.executions.at(-1);
    if (last?.verdict === 'fail') {
      const reviewer = steps.find((item) => item.id === last.stepId);
      parts.push(
        `<why_it_came_back step="${reviewer?.title ?? ''}">\n${last.members.map((member) => encode(clip(stripVerdict(member.content)))).join('\n\n')}\n</why_it_came_back>\nFix every point above and deliver the full new version, not a list of changes.`,
      );
    }
  }

  if (note?.trim()) parts.push(`<note_from_leader>\n${note.trim()}\n</note_from_leader>`);

  if (step.passCriteria)
    parts.push(
      [
        `<pass_criteria>\n${step.passCriteria}\n</pass_criteria>`,
        'You decide whether the work passes. List every problem with where it is and what would fix it. If there is none, say in one line why it passes.',
        'End your answer with exactly one of these lines: <verdict>pass</verdict> or <verdict>fail</verdict>',
      ].join('\n'),
    );
  else
    parts.push(
      'Your final message is what the next steps work with. Put the complete result in it, not a report about what you did. Write in the language of the user request.',
    );

  return parts.join('\n\n');
};

const describeStep = (
  step: GroupFlowStep,
  index: number,
  steps: GroupFlowStep[],
  getName: AgentNameResolver,
) => {
  const numberOf = (id: string) => steps.findIndex((item) => item.id === id) + 1;
  const who =
    step.type === 'confirm'
      ? 'the user decides'
      : step.type === 'leader'
        ? 'you'
        : (step.agentIds ?? []).map((id) => `${getName(id) ?? 'unknown'} (${id})`).join(', ');
  return [
    `${index + 1}. [${step.id}] ${step.title}: ${who}`,
    step.instruction && `   do: ${step.instruction}`,
    step.inputs && `   reads: step ${step.inputs.map(numberOf).join(', ')}`,
    step.passCriteria && `   passes when: ${step.passCriteria}`,
    step.onFail &&
      `   not passed: back to step ${numberOf(step.onFail.backTo)}, at most ${step.onFail.maxRetries} time(s), then ask the user`,
  ]
    .filter(Boolean)
    .join('\n');
};

export const describeFlow = (
  flow: GroupFlow | null | undefined,
  limits: GroupRunLimits | null | undefined,
  getName: AgentNameResolver,
): string => {
  const steps = flow?.steps ?? [];
  const lines =
    steps.length > 0
      ? steps.map((step, index) => describeStep(step, index, steps, getName))
      : ['No flow is set up yet.'];
  if (flow?.stepByStep)
    lines.push('The user wants to confirm every step: the run stops after each of them.');
  const limitText = [
    limits?.maxCost && `at most $${limits.maxCost} a run`,
    limits?.maxDuration && `at most ${limits.maxDuration} minutes a run`,
    limits?.compressionThreshold &&
      `context is compressed at ${Math.round(limits.compressionThreshold * 100)}% of the window`,
  ].filter(Boolean);
  if (limitText.length > 0) lines.push(`Limits: ${limitText.join(', ')}.`);
  return lines.join('\n');
};

/** Goes into the leader's group context, next to the member list. */
export const buildFlowContext = (
  flow: GroupFlow | null | undefined,
  limits: GroupRunLimits | null | undefined,
  getName: AgentNameResolver,
): string => {
  const rules = flow?.steps.length
    ? 'When the user asks for something this flow produces, say in one sentence how you will go about it and call runFlowStep. That holds for short, simple and one-line requests too: the user built the flow so that every piece goes through it and was told it runs next, so never write the result yourself in its place, unless the user asks you to skip the flow. For a question or small talk, just answer. When the user wants ideas, opinions or a discussion instead of what the flow produces, let the members talk with broadcast or speak. When the user wants the flow to change, call updateFlow with the complete new list of steps.'
    : 'When the user describes who does what in which order, or what counts as good enough, turn it into steps with updateFlow. Until then, dispatch members as you see fit.';
  return `<group_flow>\n${describeFlow(flow, limits, getName)}\n\n${rules}\n</group_flow>`;
};
