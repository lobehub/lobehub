export interface DeploymentToolGateContext {
  /** The user the run executes as. */
  userId: string;
  /** The workspace the run belongs to. */
  workspaceId?: string;
}

/**
 * Builtin tools this deployment withholds from a user's runs, on top of the ones behind a feature
 * flag. They leave the run's tool pool outright: explicit activation cannot bring them back.
 * Read while a run resolves its tools, so implementations should cache and must not throw. The
 * open-source build withholds none.
 */
export const getDeploymentDisabledToolIds = async (
  _ctx: DeploymentToolGateContext,
): Promise<string[]> => [];
