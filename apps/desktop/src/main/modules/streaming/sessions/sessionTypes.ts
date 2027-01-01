import type {
  StreamRelayQuota,
  StreamSignalDeliveryMessage,
  StreamSignalMessage,
} from '@lobechat/device-gateway-client';
import type { MessagePortMain } from 'electron';

import type { ConsentIdentity, DesktopConsentResult } from '../consent/desktopConsent';
import type { PublishingSessionInfo } from '../consent/publishingPresence';
import type { HostCommand, HostEvent, PublishingSource } from '../host/hostCommands';
import type { SignalMessage } from '../transport/signaling';
import type { SessionIdentity, StreamIdentityDeps } from './sessionIdentity';

/** The personal Device Gateway connection, as far as streaming needs it. */
export interface GatewayLink {
  readonly connected: boolean;
  onStreamSignal: (listener: (message: StreamSignalDeliveryMessage) => void) => void;
  sendStreamSignal: (signal: Omit<StreamSignalMessage, 'type'>) => void;
}

/** One stream host utility process. */
export interface HostHandle {
  kill: () => void;
  onEvent: (listener: (event: HostEvent) => void) => void;
  send: (command: HostCommand, transfer?: MessagePortMain[]) => void;
}

/** One streaming session, either role, as the session manager keeps it. */
export interface Session {
  /** Runs until the peer connection first connects. */
  connectTimer?: NodeJS.Timeout;
  /** Aborted when the session ends: its consent dialogs close and their answers trust nothing. */
  consentEnded: AbortController;
  disconnectTimer?: NodeJS.Timeout;
  hasRelay?: boolean;
  host: HostHandle;
  id: string;
  /** What the peer's signed descriptions showed so far; undefined before the first one. */
  identity?: SessionIdentity;
  /** What the host is told of the peer's identity, held until it is started. */
  identityCommand?: Extract<HostCommand, { type: 'identity' }>;
  localNetworkBlocked?: boolean;
  localNetworkTimer?: NodeJS.Timeout;
  /** The key this end signed its descriptions with. */
  ownKey?: string;
  /** The other device's id, as stamped by the gateway. */
  peer: string;
  /** Signals that arrived before the host was started. */
  pending: SignalMessage[];
  pendingOpen?: boolean;
  /** Viewer role: the session only pairs (see pairSessions). */
  purpose?: 'pair';
  /** Viewer role: connect through TURN only. */
  relayOnly?: boolean;
  /** The plan's relay limits for this session, from the gateway. */
  relayQuota?: StreamRelayQuota;
  /** The gateway gave this session no relay, so a network that needs one cannot connect. */
  relayUnavailable?: boolean;
  /** Viewer role: the next open while the PC asks to turn remote control on. */
  reopenTimer?: NodeJS.Timeout;
  /** Viewer role: the person chose to compare digits with a publisher whose key changed. */
  retrust?: boolean;
  role: 'publisher' | 'viewer';
  /** Publisher role: what the viewer is shown. */
  source?: PublishingSource;
  started: boolean;
  startedAt: number;
  /** Publisher role: the viewer's name from its hello; set once it has connected. */
  viewerName?: string;
}

export interface StreamingSessionDeps {
  /** Publisher role: may `viewerDeviceId` stream this Mac's desktop? */
  authorizeDesktop?: (
    viewerDeviceId: string,
    viewerName: string,
    credential: string | undefined,
    identity: ConsentIdentity,
    /** Tells the viewer to show its digits: the person here is about to compare them. */
    onCode: () => void,
    /** Fires when the session ends: the dialog closes and the answer trusts nothing. */
    ended: AbortSignal,
  ) => Promise<DesktopConsentResult>;
  /** Publisher role: may `viewerDeviceId` pair (see consent/pairConsent)? Absent: refused. */
  authorizePair?: (
    viewerDeviceId: string,
    viewerName: string,
    identity: ConsentIdentity,
    onCode: () => void,
    ended: AbortSignal,
  ) => Promise<DesktopConsentResult>;
  /** Publisher role: may `viewerDeviceId` stream this Mac's Simulators? Absent: always. */
  authorizeSimulator?: (
    viewerDeviceId: string,
    viewerName: string,
    identity: ConsentIdentity,
    /** Tells the viewer to show its digits: the person here is about to compare them. */
    onCode: () => void,
    ended: AbortSignal,
  ) => Promise<{ granted: boolean }>;
  /**
   * Publisher role: whether this desktop publishes at all (see publishesDesktop). An open from a
   * viewer is turned down without starting a host when it does not; absent means it does.
   */
  canPublish?: () => boolean;
  createHost: () => HostHandle;
  /** Signs this end's descriptions and checks the peer's; absent, descriptions pass unsigned. */
  identity?: StreamIdentityDeps;
  log?: (message: string) => void;
  now?: () => number;
  onEnded?: (sessionId: string, reason: string) => void;
  /** Another device invites this one to open a pairing session to it (see pairInvites). */
  onInvite?: (fromDeviceId: string, sessionId: string, payload: unknown) => void;
  onLocalNetworkDenied?: (role: Session['role']) => void;
  /** Viewer role: a pairing session kept the credential its publisher issued (see pairSessions). */
  onPairCredential?: (sessionId: string) => void;
  /** Publisher role: guide the person at this Mac to a permission streaming lacks. */
  onPermissionNeeded?: (permission: 'accessibility' | 'screen') => void;
  /** Publisher role: the connected viewers changed, for the streaming indicator. */
  onPublishingChanged?: (sessions: PublishingSessionInfo[]) => void;
  /** A reject for no session here: the gateway turning down an invite this device sent. */
  onStrayReject?: (sessionId: string, fromDeviceId: string, reason: string) => void;
  /**
   * Publisher role: the code an open is turned down with when `canPublish` says no, for the viewer
   * to word (see publishRefusal); `publishing_unavailable` when absent.
   */
  refusal?: (viewerDeviceId: string) => string;
  /** Viewer role: unattended credentials issued by the publishers, per publisher device. */
  viewerCredentials?: {
    get: (publisherDeviceId: string) => string | undefined;
    save: (publisherDeviceId: string, credential: string) => void;
  };
}
