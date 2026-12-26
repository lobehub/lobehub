/**
 * Whether nightly review runs for one user, asked once per user when a night is dispatched.
 *
 * Everyone here: the runs use the user's own model budget, and a deployment that wants to limit
 * them, for example by plan, decides it here.
 */
export const canRunNightlyReview = async (_userId: string): Promise<boolean> => true;
