import type { GroupFlowHoldReason, GroupFlowStep } from '@lobechat/types';

import { findStepNumber } from './run';
import type {
  FlowRefusal,
  FlowRun,
  PlanFlowStepContext,
  PlanFlowStepRequest,
  PlanFlowStepResult,
} from './types';

/** How often the leader may get a step going again on its own before the user is asked. */
const MAX_RECOVERIES = 2;

const refuse = (refusal: FlowRefusal): PlanFlowStepResult => ({ ok: false, refusal });

const hold = (reason: GroupFlowHoldReason, message: string, stepId?: string): PlanFlowStepResult =>
  refuse({
    code: 'hold',
    hold: reason,
    message: `${message} Write this to the user in your own words and end your turn. Do not call runFlowStep again before the user answers.`,
    stepId,
  });

const label = (steps: GroupFlowStep[], stepId: string) => {
  const number = findStepNumber(steps, stepId);
  return `step ${number} "${steps[number - 1]?.title ?? stepId}"`;
};

/** Accept a step's id, or its number as people say it ("step 3"). */
export const resolveStep = (
  steps: GroupFlowStep[],
  reference: string,
): GroupFlowStep | undefined => {
  const value = String(reference).trim();
  return (
    steps.find((step) => step.id === value) ??
    (/^\d+$/.test(value) ? steps[Number(value) - 1] : undefined) ??
    steps.find((step) => step.title === value)
  );
};

const overLimit = (
  run: FlowRun,
  limits: PlanFlowStepContext['limits'],
): 'cost' | 'duration' | undefined => {
  if (limits?.maxCost && run.cost >= limits.maxCost) return 'cost';
  if (limits?.maxDuration && run.duration >= limits.maxDuration * 60_000) return 'duration';
  return undefined;
};

/**
 * Decide what a `runFlowStep` call may start. The leader proposes, this holds
 * it to the flow: order, how often work is sent back, the limits, and every
 * point where the user has the word.
 */
export const planFlowStep = (
  request: PlanFlowStepRequest,
  context: PlanFlowStepContext,
): PlanFlowStepResult => {
  const {
    flowSteps,
    flowUpdatedAt = 0,
    limits,
    memberIds,
    run,
    stepByStep,
    userSpokeAt = 0,
  } = context;
  if (flowSteps.length === 0)
    return refuse({
      code: 'noFlow',
      message:
        'This group has no flow yet. Set one up with updateFlow first, or dispatch members with the other tools.',
    });

  const resolveMembers = (step: GroupFlowStep, requested?: string[]) => {
    const agentIds = requested?.length ? requested : (step.agentIds ?? []);
    return { agentIds, missing: agentIds.filter((id) => !memberIds.includes(id)) };
  };
  const missingMembers = (missing: string[], step: GroupFlowStep) =>
    refuse({
      code: 'unknownMember',
      message:
        missing.length > 0
          ? `Not in this group: ${missing.join(', ')}. Pick members of the group for "${step.title}", or change the step with updateFlow.`
          : `"${step.title}" has nobody to do it. Name a member with updateFlow first.`,
    });

  const start = (
    step: GroupFlowStep,
    steps: GroupFlowStep[],
    extra: { attempt: number; isNewRun: boolean; limitLifted?: boolean; retry?: boolean },
    agentIds?: string[],
  ): PlanFlowStepResult => {
    const members =
      step.type === 'agents' ? resolveMembers(step, agentIds) : { agentIds: [], missing: [] };
    if (step.type === 'agents' && (members.missing.length > 0 || members.agentIds.length === 0))
      return missingMembers(members.missing, step);
    return {
      ok: true,
      plan: {
        agentIds: [...new Set(members.agentIds)],
        attempt: extra.attempt,
        index: steps.findIndex((item) => item.id === step.id),
        isNewRun: extra.isNewRun,
        limitLifted: !!extra.limitLifted,
        only: !!request.only,
        retry: !!extra.retry,
        step,
        steps,
      },
    };
  };

  const last = run?.executions.at(-1);
  const spoke = !!last && userSpokeAt > (last.endedAt ?? last.startedAt);

  // ---------- a new run ----------
  // Asked to approve at the very end, the user wants something changed instead.
  const lastSteps = last?.steps ?? [];
  const wantsChange =
    lastSteps.at(-1)?.type === 'confirm' &&
    last?.stepId === lastSteps.at(-1)?.id &&
    !!request.stepId &&
    !!resolveStep(lastSteps, request.stepId);
  const startOver =
    !run ||
    !last ||
    request.newRun ||
    request.only ||
    (run.status === 'completed' && spoke && !wantsChange);
  if (startOver) {
    if (last && last.status === 'pending' && !spoke)
      return refuse({
        code: 'busy',
        message: `${label(last.steps, last.stepId)} is still running. Wait for its result.`,
      });
    if (last && !spoke)
      return refuse({
        code: 'finished',
        message:
          run!.status === 'completed'
            ? 'This run is complete. Give the user the result. Start another run only when the user asks for it.'
            : 'A run is under way. Go on with it, or ask the user before starting over.',
      });
    // Whoever describes a flow gets to see it first: a run costs money and starts on their word.
    if (flowUpdatedAt > userSpokeAt)
      return refuse({
        code: 'justSet',
        message:
          'Not started: the flow was only just set up or changed, and a run starts when the user says so. They see the change in a card with a button to try it. Say in one or two sentences what is set up, invite them to start with the button, and end your turn. Do not say that anything was refused or not allowed.',
      });
    const step = request.stepId ? resolveStep(flowSteps, request.stepId) : flowSteps[0];
    if (!step)
      return refuse({
        code: 'unknownStep',
        message: `No step "${request.stepId}". Steps: ${flowSteps.map((item, i) => `${i + 1}. ${item.title} (${item.id})`).join('; ')}`,
      });
    return start(step, flowSteps, { attempt: 1, isNewRun: true }, request.agentIds);
  }

  // ---------- going on with the run ----------
  // Steps added or changed since are picked up, as long as the current one still exists.
  const steps = flowSteps.some((step) => step.id === last.stepId) ? flowSteps : last.steps;
  const currentIndex = steps.findIndex((step) => step.id === last.stepId);
  const current = steps[currentIndex];
  const next = steps[currentIndex + 1];
  const requested = request.stepId ? resolveStep(steps, request.stepId) : undefined;
  if (request.stepId && !requested)
    return refuse({
      code: 'unknownStep',
      message: `No step "${request.stepId}". Steps: ${steps.map((item, i) => `${i + 1}. ${item.title} (${item.id})`).join('; ')}`,
    });

  if (last.status === 'pending' && !spoke) {
    return refuse({
      code: 'busy',
      message:
        current.type === 'leader'
          ? `${label(steps, current.id)} is yours: write its result to the user first, then go on.`
          : `${label(steps, current.id)} is still running. Wait for its result.`,
    });
  }

  const attemptsOf = (stepId: string) =>
    Math.max(
      0,
      ...run.executions.filter((item) => item.stepId === stepId).map((item) => item.attempt),
    );
  const limitLifted =
    run.limitLifted || (run.limitAskedAt !== undefined && userSpokeAt > run.limitAskedAt);
  /** Whoever stepped in for someone in this run keeps the part, unless the flow names others since. */
  const crewOf = (step: GroupFlowStep): string[] | undefined => {
    const done = run.steps.find((item) => item.step.id === step.id);
    const before = done?.executions.at(-1)?.steps.find((item) => item.id === step.id);
    if (!done?.members.length || String(before?.agentIds) !== String(step.agentIds)) return;
    return done.members.map((member) => member.agentId);
  };
  const go = (step: GroupFlowStep, options: { agentIds?: string[]; retry?: boolean } = {}) => {
    const exceeded = overLimit(run, limits);
    if (exceeded && !limitLifted)
      return hold(
        exceeded,
        exceeded === 'cost'
          ? `${label(steps, step.id)} was not started. The run has cost $${run.cost.toFixed(3)}, over the limit of $${limits!.maxCost}. Tell the user where the work stands and ask whether to go on. If so, call runFlowStep again: the limit then no longer holds for this run.`
          : `${label(steps, step.id)} was not started. The run has worked for ${Math.round(run.duration / 60_000)} minutes, over the limit of ${limits!.maxDuration}. Tell the user where the work stands and ask whether to go on. If so, call runFlowStep again: the limit then no longer holds for this run.`,
        step.id,
      );
    const attempt = attemptsOf(step.id);
    return start(
      step,
      steps,
      {
        attempt: options.retry ? attempt : attempt + 1,
        isNewRun: false,
        limitLifted,
        retry: options.retry,
      },
      options.agentIds?.length ? options.agentIds : crewOf(step),
    );
  };

  // Someone did not finish. Getting the work done is the leader's job: it hands the part to
  // someone else, and only asks the user when that did not help or the user stopped it.
  if (last.status !== 'completed') {
    const failed = last.members.filter((member) => member.status !== 'completed');
    const failedIds = failed.map((member) => member.agentId);
    const again = {
      agentIds: request.agentIds?.length ? request.agentIds : failedIds,
      retry: true,
    };
    if (spoke) {
      if (!requested || requested.id === current.id) return go(current, again);
      return go(requested, { agentIds: request.agentIds });
    }

    const tries = run.executions.filter(
      (item) => item.stepId === current.id && item.retry && item.startedAt > userSpokeAt,
    ).length;
    const isStopped = failed.some((member) => member.status === 'stopped');
    if (isStopped || failed.length === 0 || tries >= MAX_RECOVERIES)
      return hold(
        'error',
        `${failed.length} member(s) of ${label(steps, current.id)} did not finish: ${failedIds.join(', ')}. ${isStopped ? 'The user stopped them.' : 'Handing it on did not help.'} Say who got stuck, why, and what was tried, and ask whether to try again, give it to someone else, or go on without it.`,
        current.id,
      );

    // Whoever handed in another part of this step would have it replaced by the new one.
    const delivered = new Set(
      run.steps
        .find((item) => item.step.id === current.id)
        ?.members.filter((member) => member.status === 'completed')
        .map((member) => member.agentId),
    );
    const isFree = (id: string) => !delivered.has(id);
    const named = new Set(request.agentIds);
    if (named.size >= failed.length && [...named].every(isFree)) return go(current, again);

    const free = memberIds.filter((id) => isFree(id) && !failedIds.includes(id));
    return refuse({
      code: 'recover',
      message: `${label(steps, current.id)} is not done: ${failedIds.join(', ')} did not finish. Do not ask the user. Call runFlowStep again with agentIds: one member for each who did not finish${
        free.length > 0
          ? `, whoever fits the part best. Free: ${free.join(', ')}. Name the same member again only when nobody else can do it.`
          : '. Nobody else is free, so let the same member try once more.'
      }`,
    });
  }

  if (last.verdict === 'unknown' && !spoke)
    return hold(
      'unclear',
      `${label(steps, current.id)} did not say whether the work passes. Show the user what it found and ask how to go on.`,
      current.id,
    );

  if (last.verdict === 'fail' && !spoke) {
    const onFail = current.onFail;
    const rejections = run.steps.find((item) => item.step.id === current.id)?.rejections ?? 1;
    const target = onFail && steps.find((step) => step.id === onFail.backTo);
    if (!target || rejections > onFail!.maxRetries)
      return hold(
        'rejected',
        target
          ? `${label(steps, current.id)} still does not pass after ${onFail!.maxRetries} round(s) of rework. Say what is missing and ask how to go on.`
          : `${label(steps, current.id)} does not pass. Say what is missing and ask how to go on.`,
        current.id,
      );
    // Sending work back is the flow's own rule, whatever step was named.
    return go(target);
  }

  if (requested && requested.id !== next?.id) {
    if (!spoke)
      return refuse({
        code: 'invalid',
        message: next
          ? `The next step is ${label(steps, next.id)}. Only the user can ask to redo or skip a step.`
          : 'That was the last step. Only the user can ask to redo one.',
      });
    return go(requested, { agentIds: request.agentIds });
  }

  if (!next)
    return refuse({
      code: 'finished',
      message: 'That was the last step. The run is complete: give the user the result.',
    });

  if (current.type === 'confirm' && !spoke)
    return hold(
      'confirm',
      `${label(steps, current.id)} waits for the user. Say what is ready and ask whether to go on.`,
      current.id,
    );
  if (stepByStep && !spoke)
    return hold(
      'stepByStep',
      `This flow stops after every step. Say what ${label(steps, current.id)} delivered and ask whether to go on with ${label(steps, next.id)}.`,
      current.id,
    );

  return go(next, { agentIds: request.agentIds });
};
