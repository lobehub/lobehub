/**
 * Wrap a refresh so a burst of change notices costs at most one refresh in flight plus one
 * trailing refresh: notices that land while a refresh runs are folded into a single re-run after
 * it settles, which still reads every change. A handler that returns nothing runs every time.
 */
export const coalesceRefresh = <A extends unknown[]>(
  run: (...args: A) => Promise<unknown> | void,
) => {
  let inFlight = false;
  let trailing: A | undefined;

  const trigger = (...args: A): void => {
    if (inFlight) {
      trailing = args;
      return;
    }
    const result = run(...args);
    if (!result) return;
    inFlight = true;
    void Promise.resolve(result)
      .catch(() => {
        // The caller owns error reporting; a failed refresh must not block the next notice.
      })
      .finally(() => {
        inFlight = false;
        const next = trailing;
        trailing = undefined;
        if (next) trigger(...next);
      });
  };
  return trigger;
};
