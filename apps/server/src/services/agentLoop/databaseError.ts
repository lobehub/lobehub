// Lost connections, aborted transactions, exhausted resources and shutdowns.
const transient = /^(?:08|40|53|57P)|^55P03$|^(?:ECONN|EPIPE$|ETIMEDOUT$)/;

/** Whether the same work can succeed when it is repeated unchanged. */
export function isTransientDatabaseError(error: unknown) {
  for (let cause = error, depth = 0; cause instanceof Error && depth < 5; depth++) {
    const { code } = cause as { code?: unknown };
    if (typeof code === 'string' && transient.test(code)) return true;
    ({ cause } = cause);
  }
  return false;
}
