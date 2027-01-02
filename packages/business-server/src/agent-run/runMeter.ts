/**
 * What an operation of a run is doing, as far as measuring its time goes.
 *
 * - `working`: it executes (a model call, a tool, the steps in between).
 * - `delegating`: it waits on work it started, such as sub-agents or an async
 *   tool. That is still the run's work, unless what it waits on is itself
 *   `waiting`.
 * - `waiting`: it cannot continue until someone acts: a person who answers or
 *   approves, or a client that connects.
 */
export type AgentRunMeterState = 'delegating' | 'waiting' | 'working';

/**
 * Where an operation executes.
 *
 * - `server`: the built-in agent runtime.
 * - `external`: an external agent (Claude Code, Codex, …) the server
 *   dispatched to a device or a sandbox.
 * - `local`: an external agent Desktop spawned on the user's own machine.
 */
export type AgentRunMeterRuntime = 'external' | 'local' | 'server';

export interface StartAgentRunMeterParams {
  agentId?: string | null;
  /**
   * The operation this one carries on after a person answered or approved.
   * Both are one run; the time in between is not its work.
   */
  continuesOperationId?: string | null;
  model?: string | null;
  operationId: string;
  /** The operation that started this one, for a sub-agent or a group member. */
  parentOperationId?: string | null;
  provider?: string | null;
  runtime: AgentRunMeterRuntime;
  /** Set when the operation is at work from the start instead of being queued. */
  state?: Extract<AgentRunMeterState, 'working'>;
  taskId?: string | null;
  topicId?: string | null;
  trigger?: string | null;
  userId: string;
  workspaceId?: string | null;
}

export interface SignalAgentRunMeterParams {
  operationId: string;
  /**
   * The state the operation is in from now on. Left out by a heartbeat, which
   * only says the operation is still alive.
   */
  state?: AgentRunMeterState;
  userId: string;
}

export interface FinishAgentRunMeterParams {
  /** When the operation ended; defaults to now. */
  endedAt?: Date;
  /** The operation stopped answering and was given up: its time ends at its last signal. */
  lost?: boolean;
  operationId: string;
  /** The terminal reason (`done`, `error`, `interrupted`, …). */
  reason: string;
  userId: string;
}

/**
 * Measures how long agent runs work. Every operation reports its start, its
 * signs of life and its end; an implementation decides how the operations of
 * one run add up. The default measures nothing.
 *
 * Measuring must never affect a run: an implementation does not throw, does not
 * refuse a run, and returns promptly when its storage does not.
 */
export const startAgentRunMeter = async (_params: StartAgentRunMeterParams): Promise<void> => {};

/** Reports a sign of life, and the state the operation is in when that changed. */
export const signalAgentRunMeter = async (_params: SignalAgentRunMeterParams): Promise<void> => {};

/** Ends the operation. Later signals of it are ignored; repeating the call is harmless. */
export const finishAgentRunMeter = async (_params: FinishAgentRunMeterParams): Promise<void> => {};
