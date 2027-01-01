import { type Operation, type OperationLink, TRPCClientError, type TRPCLink } from '@trpc/client';
import { observable } from '@trpc/server/observable';

import { isDesktop } from '@/const/version';
import type { LambdaRouter } from '@/server/routers/lambda';

import { isGoApiProcedure } from './methods';
import { getTicket, type Ticket } from './ticket';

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

type Next = Parameters<OperationLink<LambdaRouter>>[0]['next'];

/** Asks tRPC for a ticket. Several calls wait for it, so none of them can cancel it. */
const issueTicket = (next: Next, op: Operation) =>
  new Promise<Ticket>((resolve, reject) => {
    next({
      ...op,
      input: undefined,
      path: 'goApi.getTicket',
      signal: null,
      type: 'query',
    }).subscribe({
      error: reject,
      next: ({ result }) => resolve((result as { data: Ticket }).data),
    });
  });

/** The user's ticket. The desktop app needs none: its main process adds the token it has. */
const ticketFor = async (next: Next, op: Operation, refused?: string) => {
  if (isDesktop) return;
  const { getUserStoreState } = await import('@/store/user/store');
  return getTicket(() => issueTicket(next, op), getUserStoreState().user?.id, refused);
};

/**
 * Sends the procedures that the API service in Go has too to that one, once the user has chosen it
 * in Labs. An error is shown as it is: falling back to tRPC would hide that the service is broken.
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
        const calls = createGoApiCalls(options.fetch);
        const ask = async (ticket: string | undefined) => {
          signal.throwIfAborted();
          const sent = new Headers(headers);
          if (ticket) sent.set('Oidc-Auth', ticket);
          try {
            return await calls[path]({ headers: sent, signal }, op.input);
          } catch (error) {
            throw toTRPCClientError(error, path);
          }
        };
        const ticket = await ticketFor(next, op);
        const data = await ask(ticket).catch(async (error) => {
          if (!ticket || error.data?.code !== 'UNAUTHORIZED') throw error;
          // It can be too old by now. Whether the user is still signed in, tRPC says, which gives
          // out the next one.
          return ask(await ticketFor(next, op, ticket));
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
