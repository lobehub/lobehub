import type { PeerIdentities } from '../identity/peerIdentities';
import type {
  ConsentChoice,
  ConsentIdentity,
  ConsentPrompt,
  DesktopConsentResult,
} from './desktopConsent';
import type { UnattendedViewers } from './unattendedViewers';

/**
 * Decides a pairing: a viewer that only asks to be allowed from now on, before anyone needs to view
 * this computer unattended. It is asked only with the six digits to compare, so a viewer that did not
 * sign is refused without asking. Allowing says the digits matched: the viewer's key is kept as
 * compared and it gets its unattended credential, exactly as "they match, always allow" would give
 * it. `ended`: the session ended; its prompt closes and nothing is kept.
 */
export const createPairAuthorizer =
  (deps: {
    /** `viewerDeviceId`: a pairing this computer invited is asked in the app's window instead. */
    ask: (
      prompt: ConsentPrompt,
      ended: AbortSignal | undefined,
      viewerDeviceId: string,
    ) => Promise<ConsentChoice>;
    peers: Pick<PeerIdentities, 'pin'>;
    viewers: Pick<UnattendedViewers, 'issue'>;
  }) =>
  async (
    viewerDeviceId: string,
    viewerName: string,
    identity: ConsentIdentity,
    onCode?: () => void,
    ended?: AbortSignal,
  ): Promise<DesktopConsentResult> => {
    const key = identity.status === 'unsigned' ? undefined : identity.peerKey;
    const code = key ? identity.pairingCode : undefined;
    if (!key || !code) return { granted: false };
    onCode?.();
    const choice = await deps.ask(
      {
        code,
        kind: identity.status === 'changed' ? 'changed' : 'ask',
        offerAlways: false,
        scope: 'pair',
        unverified: false,
        viewerName,
      },
      ended,
      viewerDeviceId,
    );
    if (choice === 'deny' || ended?.aborted) return { granted: false };
    deps.peers.pin(viewerDeviceId, key, Date.now(), 'code');
    return { credential: deps.viewers.issue(viewerDeviceId, viewerName, key), granted: true };
  };
