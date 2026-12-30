const GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1');

/**
 * `fetch` without the limits Node sets on a silent connection. The SDK asks for the same, but
 * only as long as nobody gives it a `fetch`.
 */
export const patientFetch: typeof fetch = (input, init) => {
  // Node sets up its dispatcher with the first use of one of these.
  new Headers();
  const dispatcher = (globalThis as any)[GLOBAL_DISPATCHER];
  if (!dispatcher) return fetch(input, init);

  return fetch(input, {
    ...init,
    dispatcher: {
      dispatch: (options: object, handler: unknown) =>
        dispatcher.dispatch({ ...options, bodyTimeout: 0, headersTimeout: 0 }, handler),
    },
  } as RequestInit);
};
