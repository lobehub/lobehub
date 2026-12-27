/**
 * How long a run's subscription may go without a single event before the
 * transport asks the server whether the run already ended.
 *
 * The silent-end reconcile used to run only on a transport loss signal. A
 * terminal frame lost while the socket stays open (a dropped gateway push, a
 * hub that never forwarded it) raises no such signal, so the topic kept showing
 * "Task is running on the server" until a full reload, which then showed the
 * persisted reply at once (lobehub#24202). The check is the same
 * server-confirmed one, so a run that is only quiet — a long reasoning pass, a
 * slow tool — reads as still running and the transport keeps waiting.
 */
export const QUIET_RUN_CHECK_MS = 60_000;

/**
 * Re-arming timer for that check. `kick` restarts it on every event; when it
 * expires, `check` runs and the timer re-arms for as long as `check` returns
 * true. It arms itself on creation, so a subscription that never delivers an
 * event is checked too.
 */
export const watchQuietRun = (check: () => boolean, delayMs = QUIET_RUN_CHECK_MS) => {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const kick = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      if (check()) kick();
    }, delayMs);
  };

  kick();
  return { kick };
};
