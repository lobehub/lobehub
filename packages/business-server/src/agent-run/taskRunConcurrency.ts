export interface AcquireTaskRunSlotParams {
  /** A provisional id, moved to the operation once the run starts. */
  holderId: string;
  /** The user the run executes as. */
  userId: string;
  /** Set when the run counts toward a Workspace's shared cap, not the user's own. */
  workspaceId?: string;
}

export interface AcquireTaskRunSlotResult {
  /** `false` once every slot is taken: the run waits in the queue. */
  acquired: boolean;
  /** Whether `holderId` now holds a slot; `false` while task runs are not counted. */
  held: boolean;
}

/**
 * Takes the slot a task's run starts under, in the same pool as the runs a
 * person starts from the composer. The default never limits and holds nothing;
 * a deployment that caps concurrent runs overrides it.
 */
export const acquireTaskRunSlot = async (
  _params: AcquireTaskRunSlotParams,
): Promise<AcquireTaskRunSlotResult> => ({ acquired: true, held: false });
