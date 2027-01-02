import type { GroupFlowHoldReason, GroupFlowStep, GroupRunLimits } from '@lobechat/types';

/** One member's part in one `runFlowStep` call. */
export interface FlowMemberResult {
  agentId: string;
  /** It asked to use a tool and stands still until the user allows it. */
  awaitsApproval?: boolean;
  content: string;
  cost?: number;
  endedAt?: number;
  /** Tool message that carries the result. */
  messageId: string;
  startedAt?: number;
  /** `stopped`: the user ended it before it was done. */
  status: 'completed' | 'error' | 'pending' | 'stopped';
  threadId?: string;
}

/**
 * A message of the topic, reduced to what the flow needs. Built from database
 * rows on the server and from the loaded conversation on the client, so both
 * read the same run.
 */
export interface FlowSourceMessage {
  agentId?: string | null;
  /** The work behind this row stands still until the user allows a tool. */
  awaitsApproval?: boolean;
  content?: string | null;
  /** Model spend recorded on an assistant message, in USD. */
  cost?: number;
  createdAt: number;
  id: string;
  /** Set on the hidden per-member rows under a step with several members. */
  memberAnchor?: { agentId?: string; index?: number };
  parentId?: string | null;
  /** `pluginState` of a `runFlowStep` tool message. */
  pluginState?: Record<string, any> | null;
  role: string;
  updatedAt?: number;
}

export type FlowVerdict = 'pass' | 'fail' | 'unknown';

/** One `runFlowStep` call that started a step. */
export interface FlowExecution {
  agentIds: string[];
  attempt: number;
  cost: number;
  endedAt?: number;
  id: string;
  limitLifted?: boolean;
  members: FlowMemberResult[];
  note?: string;
  only?: boolean;
  operationId?: string;
  retry?: boolean;
  startedAt: number;
  status: 'completed' | 'error' | 'pending';
  stepId: string;
  steps: GroupFlowStep[];
  /** Only for steps with `passCriteria`. */
  verdict?: FlowVerdict;
}

export type FlowStepStatus =
  'completed' | 'error' | 'pending' | 'rejected' | 'running' | 'skipped' | 'stopped' | 'waiting';

export interface FlowStepRun {
  attempts: number;
  cost: number;
  duration: number;
  executions: FlowExecution[];
  /** Members that count for the step's result: the latest attempt, failures replaced by retries. */
  members: FlowMemberResult[];
  /** How often the step's verdict was "not passed". */
  rejections: number;
  status: FlowStepStatus;
  step: GroupFlowStep;
  verdict?: FlowVerdict;
}

export type FlowRunStatus = 'completed' | 'running' | 'stopped' | 'waiting';

export interface FlowRun {
  /** Somebody at work needs the user's permission to go on. Only while it runs. */
  awaitsApproval?: boolean;
  cost: number;
  /** The step the run stands at. */
  currentIndex: number;
  /** Time spent working, ms. Waiting for the user is left out. */
  duration: number;
  endedAt?: number;
  executions: FlowExecution[];
  /** Why the run waits for the user. Only with `status: 'waiting'`. */
  hold?: GroupFlowHoldReason;
  id: string;
  /** When the leader last had to ask about a limit. */
  limitAskedAt?: number;
  /** The user let the run go past a limit. */
  limitLifted: boolean;
  /** Ids of every tool message of the run, refused calls included. */
  messageIds: string[];
  /** Set for a trial of a single step. */
  onlyStepId?: string;
  startedAt: number;
  status: FlowRunStatus;
  steps: FlowStepRun[];
}

export interface PlanFlowStepRequest {
  /** Run only these members of the step, or put them in for members who failed. */
  agentIds?: string[];
  /** Start over instead of going on. */
  newRun?: boolean;
  /** Run this step alone, as a trial. */
  only?: boolean;
  /** Step to run. Absent = the next one. */
  stepId?: string;
}

export interface PlanFlowStepContext {
  flowSteps: GroupFlowStep[];
  /** When the flow was last set up or changed in the conversation, ms. */
  flowUpdatedAt?: number;
  limits?: GroupRunLimits | null;
  memberIds: string[];
  /** Latest run of the topic, if any. */
  run?: FlowRun;
  stepByStep?: boolean;
  /** Time of the user's latest message, ms. */
  userSpokeAt?: number;
}

export interface PlannedFlowStep {
  agentIds: string[];
  attempt: number;
  index: number;
  isNewRun: boolean;
  limitLifted: boolean;
  only: boolean;
  retry: boolean;
  step: GroupFlowStep;
  steps: GroupFlowStep[];
}

export type FlowRefusal =
  /** The user has to say something first. */
  | { code: 'hold'; hold: GroupFlowHoldReason; message: string; stepId?: string }
  | {
      code:
        | 'busy'
        | 'finished'
        | 'invalid'
        | 'justSet'
        | 'noFlow'
        /** Someone did not finish and the leader has to say who takes over. */
        | 'recover'
        | 'unknownMember'
        | 'unknownStep';
      message: string;
    };

export type PlanFlowStepResult =
  { ok: true; plan: PlannedFlowStep } | { ok: false; refusal: FlowRefusal };
