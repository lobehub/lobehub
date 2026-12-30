import { TRPCError } from '@trpc/server';

import { SandboxExecutionBlockedError } from '@/server/services/sandbox/errors';

/**
 * Rethrows a {@link SandboxExecutionBlockedError} as `PRECONDITION_FAILED`,
 * and anything else unchanged.
 *
 * The topic's placement is a drive that has since gone read-only: the request
 * is well-formed and nothing broke, but it cannot run until the topic moves to
 * a cloud machine or a temporary sandbox. Left as a plain error, tRPC answered
 * it with a 500. The error rides on as `cause`, so its `data` reaches the
 * client as `errorData.code`.
 */
export const throwSandboxExecutionBlocked = (error: unknown): never => {
  if (error instanceof SandboxExecutionBlockedError) {
    throw new TRPCError({ cause: error, code: 'PRECONDITION_FAILED', message: error.message });
  }
  throw error;
};
