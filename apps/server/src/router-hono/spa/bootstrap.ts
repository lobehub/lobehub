import { createLambdaContext } from '@/libs/trpc/lambda/context';
import { lambdaRouter } from '@/server/routers/lambda';
import type { SPABootstrap } from '@/types/spaServerConfig';

/**
 * How long the shell's closing tags may wait for the bootstrap. Past it the
 * page ships without one and the client fetches the same data as before, so a
 * slow database never holds the app longer than its own requests would.
 */
export const SPA_BOOTSTRAP_TIMEOUT = 1500;

const computeBootstrap = async (request: Request): Promise<SPABootstrap | undefined> => {
  // The same context a `/trpc/lambda` request from this browser gets: the
  // session cookie resolves the user, and a document request carries no
  // `X-Workspace-Id`, so this is the personal context the client's first
  // `getUserState()` ran in.
  const ctx = await createLambdaContext(request);
  const userId = ctx.userId;
  if (!userId) return;

  const caller = lambdaRouter.createCaller(ctx);
  const [userState, globalConfig] = await Promise.all([
    caller.user.getUserState(),
    caller.config.getGlobalConfig(),
  ]);

  return { globalConfig, userState: { ...userState, userId } };
};

/**
 * The signed-in user's bootstrap for the main shell, or `undefined` (signed
 * out, failed, or slower than `SPA_BOOTSTRAP_TIMEOUT`). Never rejects: the
 * shell streams its head first and only waits on this for its closing tags.
 */
export const loadSpaBootstrap = (request: Request): Promise<SPABootstrap | undefined> => {
  const { promise: timeout, resolve } = Promise.withResolvers<undefined>();
  const timer = setTimeout(resolve, SPA_BOOTSTRAP_TIMEOUT, undefined);
  const bootstrap = computeBootstrap(request).catch((error) => {
    console.error('[spa] bootstrap failed', error);
    return undefined;
  });

  return Promise.race([bootstrap, timeout]).finally(() => clearTimeout(timer));
};
