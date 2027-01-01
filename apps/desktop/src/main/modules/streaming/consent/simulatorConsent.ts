import type { PeerIdentities } from '../identity/peerIdentities';
import type { ConsentChoice, ConsentIdentity } from './desktopConsent';

/**
 * Decides whether a viewer may stream this Mac's Simulators. A viewer allowed from now on passes at
 * once while it signs with the key it was allowed with; everyone else is asked, once per session.
 * Only a viewer that signed can be remembered: the record rides on its pinned key, so a viewer
 * whose key changed, or that does not sign, is asked every time.
 */
export const createSimulatorAuthorizer =
  (deps: {
    ask: (prompt: { offerAlways: boolean; viewerName: string }) => Promise<ConsentChoice>;
    peers: Pick<PeerIdentities, 'allowSimulators' | 'get'>;
  }) =>
  async (
    viewerDeviceId: string,
    viewerName: string,
    identity: ConsentIdentity,
  ): Promise<{ granted: boolean }> => {
    const key = identity.status === 'verified' ? identity.peerKey : undefined;
    const record = deps.peers.get(viewerDeviceId);
    if (key && record?.publicKey === key && record.simulatorAllowed) return { granted: true };

    const choice = await deps.ask({ offerAlways: !!key, viewerName });
    if (choice === 'deny') return { granted: false };
    if (choice === 'always' && key) deps.peers.allowSimulators(viewerDeviceId, key);
    return { granted: true };
  };
