import { randomUUID } from 'node:crypto';
import os from 'node:os';

import type { StreamPairingState } from '@lobechat/electron-client-ipc';
import { MessageChannelMain, Notification } from 'electron';

import type { ConsentChoice, ConsentPrompt } from '../consent/desktopConsent';
import { createPairAuthorizer } from '../consent/pairConsent';
import type { UnattendedViewers } from '../consent/unattendedViewers';
import type { PeerIdentities } from '../identity/peerIdentities';
import { type ConsentWindowContent, invitedPairContent, type Translate } from './consentContent';
import { StreamPairing } from './pairing';
import { PairInvites } from './pairInvites';
import { PAIR_TIMEOUT_MS, type PairPort, PairSessions } from './pairSessions';
import type { StreamingSessionManager } from './sessionManager';

const FAILURES: Record<string, string> = {
  denied: 'streamingPair.failedDenied',
  identity_changed: 'streamingPair.failedIdentity',
  pair_unsupported: 'streamingPair.failedOutdated',
  viewing: 'streamingPair.failedViewing',
};

/**
 * Pairing in the running app: the windowless pair sessions, invites over the gateway, the pair
 * consent (asked in the app's window for an invite from here, else in the consent panel), the
 * invited device's panel and its notification, and every step sent to the app's windows.
 */
export const createPairing = (deps: {
  askPanel: (prompt: ConsentPrompt, ended?: AbortSignal) => Promise<ConsentChoice>;
  broadcast: (state: StreamPairingState) => void;
  peers: PeerIdentities;
  sessions: StreamingSessionManager;
  showPanel: (
    content: ConsentWindowContent,
    signal: AbortSignal,
  ) => Promise<ConsentChoice | undefined>;
  t: Translate;
  viewers: UnattendedViewers;
}) => {
  const { t } = deps;
  const platform = process.platform === 'win32' ? 'win' : 'mac';
  const pairSessions: PairSessions = new PairSessions({
    close: (sessionId, reason) => deps.sessions.close(sessionId, reason),
    createChannel: () => {
      const { port1, port2 } = new MessageChannelMain();
      return { hostPort: port1, port: port2 as PairPort };
    },
    onChange: (change) => pairing.onPairChange(change),
    open: (deviceId, options) =>
      deps.sessions.openViewer(deviceId, { ...options, purpose: 'pair' }),
    viewerName: () => os.hostname(),
  });
  const pairing: StreamPairing = new StreamPairing({
    askPanel: deps.askPanel,
    broadcast: deps.broadcast,
    cancelPair: (sessionId) => pairSessions.cancel(sessionId),
    invites: new PairInvites({
      newId: randomUUID,
      ownName: () => os.hostname(),
      send: (signal) => deps.sessions.sendInvite(signal),
    }),
    notify: (outcome, host, reason) => {
      if (!Notification.isSupported()) return;
      const title =
        outcome === 'paired'
          ? t('streamingPair.pairedTitle', { host })
          : t('streamingPair.failedTitle', { host });
      const body =
        outcome === 'paired'
          ? t('streamingPair.pairedBody', { host })
          : t(FAILURES[reason ?? ''] ?? 'streamingPair.failedOther', { host });
      new Notification({ body, title }).show();
    },
    showInvitedPanel: (panel, signal) =>
      deps.showPanel(
        invitedPairContent(t, panel, { expiresAt: Date.now() + PAIR_TIMEOUT_MS, platform }),
        signal,
      ),
    startPair: (deviceId, options) => pairSessions.start(deviceId, options),
  });
  const authorize = createPairAuthorizer({
    ask: (prompt, ended, viewerDeviceId) => pairing.ask(viewerDeviceId, prompt, ended),
    peers: deps.peers,
    viewers: deps.viewers,
  });
  /** Publisher role: a viewer that only pairs (see consent/pairConsent). */
  const authorizePair: ReturnType<typeof createPairAuthorizer> = async (
    viewerDeviceId,
    viewerName,
    identity,
    onCode,
    ended,
  ) => {
    const result = await authorize(viewerDeviceId, viewerName, identity, onCode, ended);
    pairing.settled(viewerDeviceId, result.granted);
    return result;
  };
  return { authorizePair, pairSessions, pairing };
};
