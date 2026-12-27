import {
  LOBEHUB_SKILL_ACCOUNT_FAILURE_MESSAGE,
  LOBEHUB_SKILL_ACCOUNT_SUCCESS_MESSAGE,
} from '@/const/skillConnection';

import { ConnectorOAuthError } from './connectorOAuth';

const POLL_INTERVAL_MS = 2000;
const TIMEOUT_MS = 5 * 60_000;
/** How long the user is back on this page before a sign-in counts as given up. */
const CLOSED_GRACE_MS = 4000;
/** The system browser cannot be watched, and switching back and forth is normal there. */
const UNWATCHED_GRACE_MS = 30_000;

/** Where the provider's window ends; none on desktop, whose own pages a browser cannot open. */
export const getSkillAccountRedirectUri = (provider: string): string | undefined =>
  window.location.protocol.startsWith('http')
    ? `${window.location.origin}/oauth/callback/success?provider=${encodeURIComponent(provider)}&flow=account`
    : undefined;

/**
 * Send the sign-in window to `authorizeUrl` and wait until `check` finds what it
 * connected. Only Market knows that; the window's message just asks sooner.
 *
 * A provider can cut the window off from this page, which then reads as closed
 * while the user is still in it. So a closed one counts as given up only once
 * the user has been back here for a moment.
 */
export const waitForSkillAccount = async <T>(
  popup: Window | null | undefined,
  authorizeUrl: string,
  check: () => Promise<T | undefined>,
): Promise<T> => {
  if (popup === null) throw new ConnectorOAuthError('blocked');
  if (popup?.closed) throw new ConnectorOAuthError('dismissed');
  if (popup) popup.location.href = authorizeUrl;
  // The desktop shell hands it to the system browser
  else window.open(authorizeUrl, '_blank');

  let failed = false;
  let wake: (() => void) | undefined;
  const onMessage = (event: MessageEvent) => {
    if (event.origin !== window.location.origin || event.source !== popup) return;
    failed ||= event.data?.type === LOBEHUB_SKILL_ACCOUNT_FAILURE_MESSAGE;
    if (failed || event.data?.type === LOBEHUB_SKILL_ACCOUNT_SUCCESS_MESSAGE) wake?.();
  };
  window.addEventListener('message', onMessage);

  const startedAt = Date.now();
  const grace = popup ? CLOSED_GRACE_MS : UNWATCHED_GRACE_MS;
  let backSince: number | undefined;
  try {
    for (;;) {
      await new Promise<void>((resolve) => {
        wake = resolve;
        setTimeout(resolve, POLL_INTERVAL_MS);
      });
      if (failed) throw new ConnectorOAuthError('failed');
      const found = await check();
      if (found !== undefined) return found;

      const now = Date.now();
      if (now - startedAt > TIMEOUT_MS) throw new ConnectorOAuthError('timeout');
      if ((popup && !popup.closed) || !document.hasFocus()) backSince = undefined;
      else if (backSince === undefined) backSince = now;
      else if (now - backSince >= grace)
        // Whoever closed the window knows; the system browser tells nothing
        throw new ConnectorOAuthError(popup ? 'dismissed' : 'failed');
    }
  } finally {
    window.removeEventListener('message', onMessage);
    popup?.close();
  }
};
