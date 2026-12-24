/**
 * Whose cap a run counts toward: the Workspace it runs in, shared by every
 * member, else the user's personal one. A run's slot is taken, renewed and
 * released under the same owner.
 */
export interface AgentRunSlotOwner {
  userId: string;
  workspaceId?: string | null;
}

export interface AcquireAgentRunSlotParams {
  /**
   * `false` counts the run without refusing it: a continuation of a run the
   * user already started (approval resume, queued follow-up) must not fail.
   */
  enforce: boolean;
  /** The run's operation id, or a provisional id later moved with {@link rebindAgentRunSlot}. */
  holderId: string;
  owner: AgentRunSlotOwner;
}

export interface AcquireAgentRunSlotResult {
  /** `false` once the owner's cap on concurrent runs is reached. */
  acquired: boolean;
}

/**
 * Caps how many agent runs one user, or one Workspace, has in flight. The
 * default never limits; a deployment that enforces a cap overrides these four
 * functions.
 */
export const acquireAgentRunSlot = async (
  _params: AcquireAgentRunSlotParams,
): Promise<AcquireAgentRunSlotResult> => ({ acquired: true });

/** Moves a slot taken under a provisional id to the operation id that owns it. */
export const rebindAgentRunSlot = async (
  _owner: AgentRunSlotOwner,
  _fromHolderId: string,
  _toHolderId: string,
): Promise<void> => {};

export interface RenewAgentRunSlotOptions {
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
export const renewAgentRunSlot = async (
  _owner: AgentRunSlotOwner,
  _holderId: string,
  _options?: RenewAgentRunSlotOptions,
): Promise<boolean> => true;

/** Frees the holder's slot once its run ends. */
export const releaseAgentRunSlot = async (
  _owner: AgentRunSlotOwner,
  _holderId: string,
): Promise<void> => {};
