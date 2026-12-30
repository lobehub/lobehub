import { z } from 'zod';

/**
 * Who carries a step out:
 * - `agents`: one or more members, all at once when there are several
 * - `confirm`: the user looks at the result and decides
 * - `leader`: the group leader does it itself, in the conversation
 */
export const GROUP_FLOW_STEP_TYPES = ['agents', 'confirm', 'leader'] as const;
export type GroupFlowStepType = (typeof GROUP_FLOW_STEP_TYPES)[number];

export interface GroupFlowStep {
  /** Members doing this step. Only for `agents` steps. */
  agentIds?: string[];
  id: string;
  /** Steps whose results the members get to read. Absent = every earlier step. */
  inputs?: string[];
  /** What to do in this step. */
  instruction?: string;
  /** Where the work goes when `passCriteria` is not met. */
  onFail?: { backTo: string; maxRetries: number };
  /** What counts as done. When set, the members of the step give a verdict on it. */
  passCriteria?: string;
  title: string;
  type: GroupFlowStepType;
}

export interface GroupFlow {
  /** Stop after every step and wait for the user. */
  stepByStep?: boolean;
  steps: GroupFlowStep[];
}

export interface GroupRunLimits {
  /** Share of the model's context window (0–1) at which the conversation is compressed. */
  compressionThreshold?: number;
  /** Most a single run may cost, in USD. */
  maxCost?: number;
  /** Longest a single run may work, in minutes. Waiting for the user is not counted. */
  maxDuration?: number;
}

export const DEFAULT_GROUP_FLOW_MAX_RETRIES = 2;
export const MAX_GROUP_FLOW_STEPS = 20;

export const GroupFlowStepSchema = z.object({
  agentIds: z.array(z.string()).optional(),
  id: z.string().min(1),
  inputs: z.array(z.string()).optional(),
  instruction: z.string().max(8000).optional(),
  onFail: z.object({ backTo: z.string(), maxRetries: z.number().int().min(0).max(10) }).optional(),
  passCriteria: z.string().max(4000).optional(),
  title: z.string().min(1).max(200),
  type: z.enum(GROUP_FLOW_STEP_TYPES),
});

export const GroupFlowSchema = z.object({
  stepByStep: z.boolean().optional(),
  steps: z.array(GroupFlowStepSchema).max(MAX_GROUP_FLOW_STEPS),
});

export const GroupRunLimitsSchema = z.object({
  compressionThreshold: z.number().min(0.3).max(0.95).optional(),
  maxCost: z.number().positive().max(1000).optional(),
  maxDuration: z
    .number()
    .positive()
    .max(24 * 60)
    .optional(),
});

/** Why a run does not go on by itself. All of them end with a word from the user. */
export type GroupFlowHoldReason =
  /** A `confirm` step was reached. */
  | 'confirm'
  /** The run cost more than the limit. */
  | 'cost'
  /** The run worked longer than the limit. */
  | 'duration'
  /** A member did not finish. */
  | 'error'
  /** Sent back as often as allowed and still not passed. */
  | 'rejected'
  /** The flow runs step by step. */
  | 'stepByStep'
  /** The step had to give a verdict and did not. */
  | 'unclear';

/** Stamped on the tool message of every `runFlowStep` call, under `pluginState.flow`. */
export interface GroupFlowStepStamp {
  agentIds?: string[];
  /** 1 for the first time the step runs in this run, +1 each time it is redone. */
  attempt: number;
  /** The run had passed a limit and the user let it go on. */
  limitLifted?: boolean;
  /** The leader's or the user's extra words for this step. */
  note?: string;
  /** Only this step was asked for (a single-step trial). */
  only?: boolean;
  /** Leader operation that called it; another operation can tell it was cut off. */
  operationId?: string;
  /** Members of the same attempt who failed and are run again or replaced. */
  retry?: boolean;
  runId: string;
  stepId: string;
  /** The flow as it was when the step started, so later edits do not rewrite history. */
  steps: GroupFlowStep[];
}

/** Stamped instead when a call was refused because the user has to decide first. */
export interface GroupFlowHoldStamp {
  hold: GroupFlowHoldReason;
  runId: string;
  stepId?: string;
}

export interface GroupFlowConfigSnapshot {
  flow?: GroupFlow | null;
  limits?: GroupRunLimits | null;
}

/** Stamped on the tool message of `updateFlow`, under `pluginState`. */
export interface GroupFlowUpdateState {
  after: GroupFlowConfigSnapshot;
  before: GroupFlowConfigSnapshot;
  type: 'updateFlow';
}
