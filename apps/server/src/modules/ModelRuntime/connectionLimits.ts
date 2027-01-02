import { AsyncLocalStorage } from 'node:async_hooks';

import { type Dispatcher, getGlobalDispatcher } from 'undici';

/**
 * undici breaks a connection that is silent for 300s, before its response or in the
 * middle of it. A caller that watches the provider itself, for longer than that, runs
 * its call in this scope to be the only one who gives up.
 */
const unlimited = new AsyncLocalStorage<true>();

export const withoutConnectionLimits = <T>(call: () => T): T => unlimited.run(true, call);

/** Works through the dispatcher in use, which may be a proxy or an SSRF guard. */
const liftLimits = (dispatcher: Dispatcher) =>
  ({
    dispatch: (options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler) =>
      dispatcher.dispatch({ ...options, bodyTimeout: 0, headersTimeout: 0 }, handler),
  }) as Dispatcher;

/** A `fetch` without the limits of undici inside `withoutConnectionLimits`. */
export const createLimitAwareFetch = (baseFetch: typeof fetch): typeof fetch =>
  ((input: RequestInfo | URL, init?: RequestInit & { dispatcher?: Dispatcher }) =>
    baseFetch(
      input,
      unlimited.getStore()
        ? ({
            ...init,
            dispatcher: liftLimits(init?.dispatcher ?? getGlobalDispatcher()),
          } as RequestInit)
        : init,
    )) as typeof fetch;

/**
 * A `fetch` that waits through any silence, for a tool that answers once it is done. Only for
 * a request with a deadline of its own in `signal`: nothing else ends it.
 */
export const patientFetch: typeof fetch = (input, init) =>
  fetch(input, { ...init, dispatcher: liftLimits(getGlobalDispatcher()) } as RequestInit);
