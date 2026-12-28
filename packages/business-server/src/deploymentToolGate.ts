import type { BuiltinToolResolveContext } from '@lobechat/types';

export interface DeploymentToolGateContext {
  /**
   * Where the run executes, once that is decided. A tool can then be withheld from the runs of one
   * place only. Absent when the question is about the user in general.
   */
  executionEnv?: BuiltinToolResolveContext['executionEnv'];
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
