/**
 * Told the id of a goal whose graph, decisions or status changed, so clients showing it can
 * re-read. The database package cannot reach the realtime layer, so the server registers one at
 * startup; without it (scripts, tests) nothing is announced.
 *
 * Writers call it inside their transaction, before it commits (and even when it then rolls
 * back): the listener must hold the notice until the write had time to land. A spare notice is
 * harmless, since clients only re-read.
 */
export type GoalChangeListener = (goalId: string) => void;

let goalChangeListener: GoalChangeListener | undefined;

export const registerGoalChangeListener = (listener: GoalChangeListener | undefined) => {
  goalChangeListener = listener;
};

/** Hand a changed goal to the registered listener. Never throws: the write already happened. */
export const announceGoalChange = (goalId: string) => {
  if (!goalChangeListener) return;
  try {
    goalChangeListener(goalId);
  } catch (error) {
    console.error('[GoalChanges] failed to announce a goal change:', error);
  }
};
