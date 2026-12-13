import debug from 'debug';
import type { Context } from 'hono';

import { getServerDB } from '@/database/core/db-adaptor';
import { completeComposioConnection } from '@/server/services/composio/completion';

const log = debug('lobe-server:composio:oauth-callback');

/**
 * Composio OAuth callback.
 *
 * Composio uses managed auth — the provider token exchange happens on Composio's
 * side, so this route does not exchange any code itself. It lands the user back
 * from the provider, closes the popup, and — this is the part that makes the
 * chain reliable — writes the finished connection into the connector row here,
 * server-side, before answering.
 *
 * Why the write belongs here: the popup-close poll (`updateComposioPlugin`) only
 * runs when the opener window is still alive and watching. A user who authorizes
 * and then returns to a page that was reloaded, a closed tab, or another device
 * gets an ACTIVE account at Composio and a row stuck at PENDING forever. This
 * callback is the one signal Composio always sends, whoever is looking.
 */
export const composioOAuthCallback = async (c: Context) => {
  const status = c.req.query('status');
  const oauthError = c.req.query('error');

  // Composio appends `status=success` / `status=failed` to the callback URL.
  const success = !oauthError && status !== 'failed';

  // `connected_account_id` is the id Composio finished; `state` is echoed when the
  // link carried one (see `createConnection`). Neither is proof of ownership —
  // both are query parameters anyone can edit — so the id is used only as a
  // lookup key and the write re-reads the account from Composio, which can only
  // move the row to the state Composio reports.
  const connectedAccountId = c.req.query('connected_account_id') ?? c.req.query('state');

  if (success && connectedAccountId) {
    try {
      const db = await getServerDB();
      const result = await completeComposioConnection(db, connectedAccountId);
      log('callback completion %s → %o', connectedAccountId, result);
    } catch (error) {
      // The popup still has to close: a failed write is logged, and the webhook
      // or the reconcile sweep carries the same completion.
      log('callback completion failed for %s: %O', connectedAccountId, error);
    }
  }

  const html = `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Composio authorization</title></head>
  <body style="font-family: system-ui, sans-serif; padding: 24px; text-align: center;">
    <p>${success ? 'Authorization complete. You can close this window.' : 'Authorization failed.'}</p>
    <script>
      (function () {
        setTimeout(function () { window.close(); }, 300);
      })();
    </script>
  </body>
</html>`;

  return c.html(html);
};
