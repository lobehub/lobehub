import type { AcquireAgentRunSlotResult } from './runConcurrency';

export interface AcquireWorkspaceAgentRunSlotParams {
  /** `false` counts the run without refusing it, like a personal continuation. */
  enforce: boolean;
  /**
   * The run's operation id, or a provisional id later moved with
   * {@link rebindWorkspaceAgentRunSlot}.
   */
  holderId: string;
  /** The member the run executes as. */
  userId: string;
  /** When the caller started waiting; earlier waiters take freed slots first. */
  waitingSince?: Date;
  workspaceId: string;
}

/**
 * Caps how many agent runs one Workspace has in flight, shared by all its
 * members. The default never limits; a deployment that enforces a cap overrides
 * these four functions. A run in a Workspace never takes a personal slot.
 */
export const acquireWorkspaceAgentRunSlot = async (
  _params: AcquireWorkspaceAgentRunSlotParams,
): Promise<AcquireAgentRunSlotResult> => ({ acquired: true });

/** Moves a slot taken under a provisional id to the operation id that owns it. */
export const rebindWorkspaceAgentRunSlot = async (
  _workspaceId: string,
  _fromHolderId: string,
  _toHolderId: string,
): Promise<void> => {};

export interface RenewWorkspaceAgentRunSlotOptions {
  /**
   * `true` gives the slot up while the run waits on a person, `false` takes it
   * back, over the cap if need be. Omitted, the slot stays as it is.
   */
  parked?: boolean;
}

/**
 * Keeps a running holder's slot from lapsing. Never gives a slot to a run that
 * holds none, and returns `false` for one.
 */
export const renewWorkspaceAgentRunSlot = async (
  _workspaceId: string,
  _holderId: string,
  _options?: RenewWorkspaceAgentRunSlotOptions,
): Promise<boolean> => true;

/** Frees the holder's slot once its run ends. */
export const releaseWorkspaceAgentRunSlot = async (
  _workspaceId: string,
  _holderId: string,
): Promise<void> => {};
