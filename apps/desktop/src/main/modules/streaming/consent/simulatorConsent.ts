import type { PeerIdentities } from '../identity/peerIdentities';
import type { ConsentChoice, ConsentIdentity } from './desktopConsent';

/**
 * Decides whether a viewer may stream this Mac's Simulators. A viewer allowed from now on passes at
 * once while it signs with the key it was allowed with; everyone else is asked, once per session.
 * Only a viewer that signed can be remembered: the record rides on its pinned key, so a viewer
 * whose key changed, or that does not sign, is asked every time. A key met for the first time is
 * remembered once the person allowed it; after `ended` fired, nothing is.
 */
export const createSimulatorAuthorizer =
  (deps: {
    ask: (
      prompt: { offerAlways: boolean; viewerName: string },
      ended?: AbortSignal,
    ) => Promise<ConsentChoice>;
    peers: Pick<PeerIdentities, 'allowSimulators' | 'get' | 'pin'>;
  }) =>
  async (
    viewerDeviceId: string,
    viewerName: string,
    identity: ConsentIdentity,
    ended?: AbortSignal,
  ): Promise<{ granted: boolean }> => {
    const key = identity.status === 'verified' ? identity.peerKey : undefined;
    const record = deps.peers.get(viewerDeviceId);
    if (key && record?.publicKey === key && record.simulatorAllowed) return { granted: true };

    const choice = await deps.ask({ offerAlways: !!key, viewerName }, ended);
    if (choice === 'deny' || ended?.aborted) return { granted: false };
    if (key && !record) deps.peers.pin(viewerDeviceId, key);
    if (choice === 'always' && key) deps.peers.allowSimulators(viewerDeviceId, key);
    return { granted: true };
  };
