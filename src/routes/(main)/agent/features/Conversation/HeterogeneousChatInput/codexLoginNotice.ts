import type { CodexHostedLoginStatus } from '@lobechat/types';

export type CodexLoginNotice = 'expired' | 'signedOut' | 'updateRequired';

/**
 * What the composer says about the Codex login where the next run goes.
 *
 * On a cloud machine the server answers (`status.device`), and the notice never blocks sending: a
 * login made there by hand is reported late. The sandbox has no login of its own, so there a
 * missing one does block. `status` is absent until read, which says nothing either way.
 */
export const resolveCodexLoginNotice = (
  status: CodexHostedLoginStatus | undefined,
  { inSandbox }: { inSandbox: boolean },
): { blocksSending: boolean; notice?: CodexLoginNotice } => {
  if (!status) return { blocksSending: false };
  const signedOut = status.account?.expired ? 'expired' : 'signedOut';

  if (inSandbox) {
    const missing = !status.account || status.account.expired;
    return missing ? { blocksSending: true, notice: signedOut } : { blocksSending: false };
  }
  if (status.device === 'signed-out') return { blocksSending: false, notice: signedOut };
  if (status.device === 'update-required')
    return { blocksSending: false, notice: 'updateRequired' };
  return { blocksSending: false };
};
