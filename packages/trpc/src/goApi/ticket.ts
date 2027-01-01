export interface Ticket {
  /** Seconds. */
  expiresIn: number;
  token: string;
}

/** Long enough for a slow call to arrive with the one it was given. */
const SPARE_SECONDS = 60;

let kept:
  | { renewAt: number; ticket: Promise<Ticket>; token?: string; userId: string | undefined }
  | undefined;

/**
 * The ticket that the page shows the API service in Go. Calls share it until shortly before it
 * expires, and never with another user who signs in on the same page.
 *
 * @param refused the one that Go has just refused, which is not used again
 */
export const getTicket = async (
  issue: () => Promise<Ticket>,
  userId: string | undefined,
  refused?: string,
): Promise<string> => {
  const isGood =
    kept &&
    kept.userId === userId &&
    Date.now() < kept.renewAt &&
    (!refused || kept.token !== refused);
  if (!isGood) {
    const asked: NonNullable<typeof kept> = { renewAt: Infinity, ticket: issue(), userId };
    kept = asked;
    asked.ticket.then(
      ({ expiresIn, token }) => {
        asked.token = token;
        // From the time of the answer, because the clock of the device can be wrong.
        asked.renewAt = Date.now() + (expiresIn - SPARE_SECONDS) * 1000;
      },
      () => {
        if (kept === asked) kept = undefined;
      },
    );
  }
  return (await kept!.ticket).token;
};
