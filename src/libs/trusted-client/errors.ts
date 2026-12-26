const MAX_CAUSE_DEPTH = 5;

/**
 * The deployment is configured to identify users to the Market, but cannot get a token right now.
 *
 * It says nothing about the user, so never report it as "not signed in" or "not the owner".
 */
export class TrustedClientUnavailableError extends Error {
  constructor(cause?: unknown) {
    // Shown to users; the reason stays in `cause`.
    super('The service is temporarily unavailable. Please try again later.', { cause });
    this.name = 'TrustedClientUnavailableError';
  }
}

/** Finds a {@link TrustedClientUnavailableError} in an error or in what caused it. */
export const findTrustedClientUnavailable = (
  error: unknown,
): TrustedClientUnavailableError | undefined => {
  let current = error;
  for (let depth = 0; current && depth <= MAX_CAUSE_DEPTH; depth++) {
    if (current instanceof TrustedClientUnavailableError) return current;
    current = (current as { cause?: unknown }).cause;
  }
};
