import type { StreamRelayQuota } from '@lobechat/device-gateway-client';

import type { HostSessionIdentity } from '../sessions/sessionIdentity';
import type { IceServerInput } from '../transport/iceServers';
import type { SignalMessage } from '../transport/signaling';

export type PublishingSource =
  | { kind: 'display' }
  | { kind: 'android'; name: string }
  | { kind: 'simulator'; name: string }
  | { kind: 'window'; name: string };

/** Commands the main process sends to the stream host utility process over its parentPort. */
export type HostCommand =
  | { type: 'attach-viewer' }
  /** Publisher and viewer in one process over localhost: this Mac's own Simulators. */
  | { type: 'start-loopback' }
  /** One end of a real session; signaling flows through the main process and Device Gateway. */
  | {
      /**
       * Viewer role: trusting the publisher's changed key again, so its hello asks the person
       * there to compare the six digits.
       */
      confirmCode?: boolean;
      iceServers: IceServerInput[];
      /** Viewer role: connect through TURN only and log what the relay answers. */
      relayOnly?: boolean;
      /** The plan's relay limits, kept while the session goes through the relay. */
      relayQuota?: StreamRelayQuota;
      role: 'publisher' | 'viewer';
      type: 'start';
      /** Viewer role: the credential this publisher issued earlier, presented in the hello. */
      unattendedCredential?: string;
    }
  | { message: SignalMessage; type: 'signal' }
  /** What the main process found out about the peer's device identity, whenever it changes. */
  | {
      identity: HostSessionIdentity;
      type: 'identity';
      /** Viewer role: presented in the hello, now that the publisher proved who it is. */
      unattendedCredential?: string;
    }
  /** Publisher role: the person here is comparing digits; the viewer shows its own. */
  | { requestId: number; state: 'confirm-code'; type: 'consent-progress' }
  /** The main process's answer to a `consent-request`. */
  | { credential?: string; granted: boolean; requestId: number; type: 'consent-result' }
  /** Ends the host; a viewer window is told `reason` first. */
  | { reason?: string; type: 'stop' }
  /** Viewer role: still opening, waiting on the other end (`remote_control_asking`). */
  | { reason: string; type: 'waiting' };

/** Events the stream host sends back to the main process. */
export type HostEvent =
  | { message: SignalMessage; type: 'signal' }
  /** The PeerConnection state (`connected`, `disconnected`, `failed`, `closed`, …). */
  | { state: string; type: 'peer-state' }
  /** Publisher role: the viewer chose the desktop; may this Mac's user be streamed? */
  | {
      /** The viewer asked to compare digits (it is trusting this Mac's changed key again). */
      confirmCode?: boolean;
      credential?: string;
      requestId: number;
      /** What the viewer wants: the desktop (absent), this Mac's Simulators, or to pair. */
      scope?: 'pair' | 'simulator';
      type: 'consent-request';
      viewerName: string;
    }
  /** Publisher role: who is watching and what, for the streaming indicator. */
  | { source?: PublishingSource; type: 'publishing'; viewerName: string }
  | { type: 'local-network-blocked' }
  /**
   * Publisher role: streaming lacks a permission on this Mac; guide whoever sits at it to allow it.
   * `accessibility` is the permission to control the Mac (remote input, dropping files).
   */
  | { permission: 'accessibility' | 'screen'; type: 'permission-needed' }
  /** Viewer role: the publisher allowed this device unattended access; keep the credential. */
  | { credential: string; type: 'unattended-credential' }
  /**
   * Viewer role: the person at the publisher allowed this session right after comparing the six
   * digits (the consent went confirm-code, then granted).
   */
  | { type: 'code-confirmed' }
  /** Synthesized by the main process when the utility process exits (crash or `stop`). */
  | { code: number; type: 'exited' };
