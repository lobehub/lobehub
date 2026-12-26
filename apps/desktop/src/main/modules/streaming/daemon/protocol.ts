import type { PublishingSessionInfo } from '../consent/publishingPresence';
import type { UnattendedViewer } from '../consent/unattendedViewers';

/** Bumped whenever a message changes shape; an app and a daemon that disagree do not talk. */
export const STREAM_DAEMON_PROTOCOL = 1;

/** What the daemon needs to connect to Device Gateway as this device. */
export interface DaemonGatewayConfig {
  deviceId: string;
  gatewayUrl: string;
  serverUrl: string;
  token: string;
  userId: string;
}

/** App → daemon. */
export type AppToDaemon =
  | { appVersion: string; protocol: number; type: 'hello' }
  /** Signed in (or the token was refreshed); undefined when signed out. */
  | { config?: DaemonGatewayConfig; type: 'gateway' }
  /** The unattended viewers allowed on this Mac (hashes only), for when the app is away. */
  | { type: 'viewers'; viewers: Record<string, UnattendedViewer> }
  | { credential?: string; granted: boolean; requestId: number; type: 'consent-result' }
  | { sessionId: string; type: 'end-session' }
  /** The app is restarting (update, relaunch): keep the sessions until it is back. */
  | { type: 'keep' }
  /** The user quit the app: end every session and exit. */
  | { type: 'stop' }
  /** The app runs newer code: exit once no session is live, so the app starts a new daemon. */
  | { type: 'retire' };

/** Daemon → app. */
export type DaemonToApp =
  | { daemonVersion: string; pid: number; protocol: number; type: 'welcome' }
  /** Whether the daemon's own gateway connection is up, i.e. stream opens can reach it. */
  | { ready: boolean; type: 'gateway-status' }
  | {
      credential?: string;
      requestId: number;
      type: 'consent-request';
      viewerDeviceId: string;
      viewerName: string;
    }
  | { sessions: PublishingSessionInfo[]; type: 'publishing' }
  | { type: 'local-network-denied' };
