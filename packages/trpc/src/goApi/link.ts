import { TRPCClientError, type TRPCLink } from '@trpc/client';
import { observable } from '@trpc/server/observable';

import type { LambdaRouter } from '@/server/routers/lambda';

import { isGoApiProcedure } from './methods';

export interface GoApiLinkOptions {
  fetch: typeof globalThis.fetch;
  headers: () => Promise<HeadersInit>;
}

/** Labs: the user has chosen the service in Go, and this deployment has one. */
const isChosen = async () => {
  // dynamic import to avoid circular dependency
  const [{ getServerConfigStoreState }, { serverConfigSelectors }] = await Promise.all([
    import('@/store/serverConfig/store'),
    import('@/store/serverConfig/selectors'),
  ]);
  const serverConfig = getServerConfigStoreState();
  if (!serverConfig || !serverConfigSelectors.enableGoApi(serverConfig)) return false;

  const [{ getUserStoreState }, { labPreferSelectors }] = await Promise.all([
    import('@/store/user/store'),
    import('@/store/user/slices/preference/selectors/labPrefer'),
  ]);
  return labPreferSelectors.enableGoApi(getUserStoreState());
};

/**
 * Sends the procedures that the API service in Go has too to that one, once the user has chosen it
 * in Labs. An error is shown as it is: falling back to tRPC would hide that the service is broken.
 *
 * It goes out as a call of tRPC does, and so shows the same: the browser adds the cookie of the
 * session, and the main process of the desktop app its token.
 */
export const goApiLink =
  (options: GoApiLinkOptions): TRPCLink<LambdaRouter> =>
  () =>
  ({ next, op }) => {
    const { path } = op;
    if (op.type !== 'query' || !isGoApiProcedure(path)) return next(op);

    return observable((observer) => {
      const stopped = new AbortController();
      let passedOn: { unsubscribe: () => void } | undefined;

      const run = async () => {
        if (!(await isChosen())) {
          if (!stopped.signal.aborted) passedOn = next(op).subscribe(observer);
          return;
        }

        const [{ createGoApiCalls }, { toTRPCClientError }, headers] = await Promise.all([
          import('./calls'),
          import('./error'),
          options.headers(),
        ]);
        const signal = op.signal ? AbortSignal.any([op.signal, stopped.signal]) : stopped.signal;
        signal.throwIfAborted();
        const calls = createGoApiCalls(options.fetch);
        const data = await calls[path]({ headers, signal }, op.input).catch((error) => {
          throw toTRPCClientError(error, path);
        });
        observer.next({ result: { data, type: 'data' } });
        observer.complete();
      };
      run().catch((error) => observer.error(TRPCClientError.from(error)));

      return () => {
        stopped.abort();
        passedOn?.unsubscribe();
      };
    });
  };
