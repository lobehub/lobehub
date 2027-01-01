import type { PeerIdentities } from '../identity/peerIdentities';
import type { ConsentChoice, ConsentIdentity, ConsentPrompt } from './desktopConsent';

/**
 * Decides whether a viewer may stream this Mac's Simulators. Simulators show only the apps being
 * built, so with `trustAccountDevices` (the default) every device of the account that signs with
 * the key kept for it passes at once, and one met for the first time is remembered and passes too.
 * Otherwise, a viewer allowed from now on passes while it signs with that key; everyone else is asked, once per session,
 * with the same six digits as the desktop question whenever both ends signed (`onCode` tells the
 * viewer to show its own). A viewer whose key changed is warned about and, once the digits matched,
 * trusted with the new key. One that does not sign can be allowed this time only. A key met for the
 * first time is remembered once the person allowed it; after `ended` fired, nothing is.
 */
export const createSimulatorAuthorizer =
  (deps: {
    ask: (prompt: ConsentPrompt, ended?: AbortSignal) => Promise<ConsentChoice>;
    peers: Pick<PeerIdentities, 'allowSimulators' | 'get' | 'pin' | 'upgrade'>;
    /** Let the account's devices in without asking, unless their key changed or they do not sign. */
    trustAccountDevices?: () => boolean;
  }) =>
  async (
    viewerDeviceId: string,
    viewerName: string,
    identity: ConsentIdentity,
    onCode?: () => void,
    ended?: AbortSignal,
  ): Promise<{ granted: boolean }> => {
    const key = identity.status === 'unsigned' ? undefined : identity.peerKey;
    const record = deps.peers.get(viewerDeviceId);
    if (identity.status === 'verified' && key && deps.trustAccountDevices?.()) {
      if (!record) deps.peers.pin(viewerDeviceId, key);
      return { granted: true };
    }
    if (
      identity.status === 'verified' &&
      key &&
      record?.publicKey === key &&
      record.simulatorAllowed
    )
      return { granted: true };

    const code = key ? identity.pairingCode : undefined;
    const kind = identity.status === 'changed' ? 'changed' : 'ask';
    if (code) onCode?.();
    const choice = await deps.ask(
      {
        ...(code && { code }),
        kind,
        offerAlways: !!code,
        scope: 'simulator',
        unverified: !code,
        viewerName,
      },
      ended,
    );
    if (choice === 'deny' || ended?.aborted) return { granted: false };

    // Allowing with the digits on screen says they matched.
    if (key && code) {
      if (kind === 'changed') deps.peers.pin(viewerDeviceId, key, Date.now(), 'code');
      else {
        if (!record) deps.peers.pin(viewerDeviceId, key);
        deps.peers.upgrade(viewerDeviceId, key);
      }
      if (choice === 'always') deps.peers.allowSimulators(viewerDeviceId, key);
    }
    return { granted: true };
  };
