import type { FlowStepDraft } from './flow/config';
/**
 * API names for Group Management tool
 *
 * Note: Member management APIs (searchAgent, inviteAgent, createAgent, removeAgent)
 * are handled by group-agent-builder tool. This tool focuses on orchestration.
 */
export const GroupManagementApiName = {
  // ==================== Communication Coordination ====================
  /** Let a specific agent speak (synchronous, immediate response) */
  speak: 'speak',
  /** Let multiple agents speak simultaneously (parallel responses) */
  broadcast: 'broadcast',
  /** Delegate the conversation to a specific agent (supervisor exits) */
  delegate: 'delegate',

  // ==================== Task Execution ====================
  /** Let an agent execute a task asynchronously */
  executeAgentTask: 'executeAgentTask',
  /** Let multiple agents execute different tasks in parallel */
  executeAgentTasks: 'executeAgentTasks',
  /** Interrupt a running agent task */
  interrupt: 'interrupt',

  // ==================== Context Management ====================
  /** Summarize and compress the current conversation context */
  summarize: 'summarize',

  // ==================== Flow Control ====================
  /** Define a multi-agent collaboration workflow */
  createWorkflow: 'createWorkflow',
  /** Run the next (or a named) step of the group's flow */
  runFlowStep: 'runFlowStep',
  /** Change the group's flow and run limits */
  updateFlow: 'updateFlow',
  /** Let multiple agents vote on a decision */
  vote: 'vote',
} as const;

export type GroupManagementApiNameType =
  (typeof GroupManagementApiName)[keyof typeof GroupManagementApiName];

// ==================== Communication Params ====================

export interface SpeakParams {
  agentId: string;
  instruction?: string;
  /**
   * If true, the orchestration will end after this agent responds,
   * without calling the supervisor again.
   * Use this when the user explicitly requests a specific agent
   * and no further orchestration is needed.
   */
  skipCallSupervisor?: boolean;
}

export interface BroadcastParams {
  agentIds: string[];
  instruction?: string;
  /**
   * If true, the orchestration will end after agents respond,
   * without calling the supervisor again.
   * Use this when the user explicitly requests specific agents
   * and no further orchestration is needed.
   */
  skipCallSupervisor?: boolean;
}

export interface DelegateParams {
  agentId: string;
  reason?: string;
}

// ==================== Task Execution Params ====================

export interface ExecuteTaskParams {
  agentId: string;
  /** Clear instruction describing the task to perform */
  instruction: string;
  /**
   * Whether to run on the desktop client (for local file/shell access).
   * MUST be true when task requires local-system tools. Default is false (server execution).
   */
  runInClient?: boolean;
  /**
   * If true, the orchestration will end after the task completes,
   * without calling the supervisor again.
   * Use this when the task is the final action needed.
   */
  skipCallSupervisor?: boolean;
  timeout?: number;
  /** Brief title describing what this task does (shown in UI) */
  title: string;
}

export interface TaskItem {
  /** The ID of the agent to execute this task */
  agentId: string;
  /** Detailed instruction for the agent to execute */
  instruction: string;
  /** Optional timeout in milliseconds for this specific task */
  timeout?: number;
  /** Brief title describing what this task does (shown in UI) */
  title: string;
}

export interface ExecuteTasksParams {
  /**
   * If true, the orchestration will end after all tasks complete,
   * without calling the supervisor again.
   */
  skipCallSupervisor?: boolean;
  /** Array of tasks to execute, each assigned to a specific agent */
  tasks: TaskItem[];
}

export interface InterruptParams {
  taskId: string;
}

// ==================== Context Management Params ====================

export interface SummarizeParams {
  focus?: string;
  preserveRecent?: number;
}

// ==================== Flow Control Params ====================

export interface WorkflowStep {
  agentId: string;
  instruction?: string;
  waitForCompletion?: boolean;
}

export interface CreateWorkflowParams {
  autoExecute?: boolean;
  name: string;
  steps: WorkflowStep[];
}

export interface RunFlowStepParams {
  /** Members to run instead of the ones the step names, e.g. to replace one who failed */
  agentIds?: string[];
  /** Start a new run from the first step (or from `stepId`) */
  newRun?: boolean;
  /** Extra words for this step, e.g. what the user wants changed */
  note?: string;
  /** Run only the named step, as a trial */
  only?: boolean;
  /** Step id or number. Absent = the next step of the run */
  stepId?: string;
}

export interface UpdateFlowParams {
  limits?: {
    compressionThreshold?: number | null;
    maxCost?: number | null;
    maxDuration?: number | null;
  };
  stepByStep?: boolean;
  /** The complete new list of steps */
  steps?: FlowStepDraft[];
}

export interface VoteOption {
  description?: string;
  id: string;
  label: string;
}

export interface VoteParams {
  options: VoteOption[];
  question: string;
  requireReasoning?: boolean;
  voterAgentIds?: string[];
}

// ==================== Result Types ====================

export interface VoteResult {
  agentId: string;
  reasoning?: string;
  selectedOptionId: string;
}

// ==================== State Types for UI Rendering ====================

export type ExecuteTaskStatus =
  | 'processing'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'timeout'
  | 'interrupted';

export interface ExecuteTaskState {
  cost?: { total: number };
  error?: string;
  status: ExecuteTaskStatus;
  stepCount?: number;
  threadId: string;
  usage?: {
    completion_tokens?: number;
    prompt_tokens?: number;
    total_tokens?: number;
  };
}

export interface InterruptState {
  cancelled: boolean;
  operationId?: string;
  taskId: string;
}
