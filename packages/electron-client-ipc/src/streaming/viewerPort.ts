// Messages on the MessagePort between the stream host (utility process) and the viewer window.
import type { ControlMessage, InputMessage, StreamQuality, StreamSource } from './protocol';

export type ClipboardMime = 'image/png' | 'text/plain';

export const STREAM_VIEWER_PORT_CHANNEL = 'streamViewerPort';
/**
 * The viewer page posts this to its own window once it listens for the port; the preload hands the
 * port over then, whichever of the two arrives first. A port can be handed over once.
 */
export const STREAM_VIEWER_PORT_REQUEST = 'streamViewerPortRequest';

/** Viewer-side input, before the transport stamps a sequence number on it. */
export type ViewerInput = InputMessage extends infer T
  ? T extends unknown
    ? Omit<T, 's'>
    : never
  : never;

export type FileTransferFailure =
  | 'cancelled'
  | 'downloads_denied'
  | 'ended'
  | 'folder'
  | 'not_allowed'
  | 'outdated'
  /** Bigger than the plan lets the relay carry; `message` is that limit in bytes. */
  | 'too_large_for_relay'
  | 'unreadable'
  | 'write_failed';

/** Where one dropped file is; `savedAs` is its name on the streamed Mac. */
export type FileTransferUpdate =
  /** `placedIn` is set once it was dropped into an app: its name, or empty when unknown. */
  | { id: number; placedIn?: string; savedAs: string; state: 'done' }
  | { id: number; message?: string; reason: FileTransferFailure; state: 'failed' }
  | { id: number; sent: number; size: number; state: 'sending' };

/**
 * What the main process found out about the publisher's device identity: `verified` (it signed
 * with its pinned key, or the first key met), `unsigned` (an older LobeHub: attended only) or
 * `changed` (trusting a changed key again). `pairingCode` is the six digits both screens show.
 */
export interface StreamPeerIdentity {
  pairingCode?: string;
  status: 'changed' | 'unsigned' | 'verified';
}

export type HostToViewerMessage =
  | {
      codec: 'h264' | 'h265';
      /** Annex-B access unit, parameter sets in-band on keyframes. */
      data: ArrayBuffer;
      key: boolean;
      /** WebCodecs codec string derived from the SPS; present on keyframes. */
      codecString?: string;
      /**
       * The parameter sets differ from the previous keyframe's: a new encoder session (source
       * switch, resolution change), so the decoder is configured afresh.
       */
      paramSetsChanged: boolean;
      /** Wall clock (Date.now) when the host finished reassembling the access unit. */
      receivedWallMs: number;
      type: 'access-unit';
    }
  /** One 20 ms Opus packet (48 kHz stereo), in sending order. */
  | { data: ArrayBuffer; type: 'audio' }
  /** How a clipboard button's request ended; `fetched` without content: the other side was empty. */
  | { action: 'sent'; type: 'clipboard' }
  | { action: 'fetched'; content?: { data: ArrayBuffer; mime: ClipboardMime }; type: 'clipboard' }
  | { action: 'failed'; message: string; type: 'clipboard' }
  /** Clipboard sync could not carry something, or does not work with the streamed Mac. */
  | {
      action: 'sync-failed';
      message?: string;
      reason: 'failed' | 'outdated' | 'too-large';
      type: 'clipboard';
    }
  | {
      /** Publisher-side numbers, present only when the publisher runs in this process (loopback). */
      publisher?: {
        audioSent: number;
        bitrate: number;
        /** Cumulative counters along the pipeline, so a stall shows which stage stopped. */
        captured: number;
        encodeP50Ms: number;
        encoderDropped: number;
        keyframeRequests: number;
        queueDropped: number;
        sent: number;
      };
      /** Access units reassembled by this viewer so far. */
      received: number;
      rttMs: number;
      type: 'stats';
    }
  | { type: 'file'; update: FileTransferUpdate }
  /** A control message from the publisher: sources, selected, error, boot progress, consent. */
  | { message: ControlMessage; type: 'control' }
  /** The PeerConnection state (`connecting`, `connected`, `disconnected`, `failed`, `closed`). */
  | { state: string; type: 'connection' }
  /**
   * The session is over and the host is exiting. `reason` is the session manager's or the
   * gateway's code: `peer_closed`, `connection_lost`, `connection_failed`, `busy`, `target_offline`…
   */
  | { reason: string; type: 'ended' }
  /** Still opening, waiting on the other end: `remote_control_asking` while a PC asks its user. */
  | { reason: string; type: 'waiting' }
  | { identity: StreamPeerIdentity; type: 'identity' }
  | { message: string; type: 'error' };

export type ViewerToHostMessage =
  /** What this window can decode, forwarded to the publisher once the connection is up. */
  | {
      decoders: { h264: boolean; hevc: boolean };
      /** Only pairs with the publisher: nothing is streamed (the main process's pair sessions). */
      purpose?: 'pair';
      type: 'hello';
      viewerName: string;
      /** This window's screen in pixels, the largest picture worth sending. */
      viewport: { height: number; width: number };
    }
  | { source: StreamSource; type: 'select' }
  /** The streamed desktop's windows, answered with a `windows` control message. */
  | { type: 'list-windows' }
  /** The sound switch. */
  | { enabled: boolean; type: 'audio' }
  /** This device's clipboard, to put on the clipboard of what is streamed. */
  | { data: ArrayBuffer; mime: ClipboardMime; type: 'clipboard-send' }
  /** Bring back the clipboard of what is streamed. */
  | { type: 'clipboard-fetch' }
  /**
   * Whether the viewer is in the streamed desktop with clipboard sync on: entering brings along what
   * was copied on this device, and while in it what is copied there arrives here.
   */
  | { active: boolean; type: 'clipboard-sync' }
  /** Send the file at `path` on this device to the streamed Mac. */
  | { batch?: number; id: number; path: string; type: 'file-send' }
  /** Files are being dragged over this point of the picture (0..1): what is there? */
  | { type: 'drop-hover'; x: number; y: number }
  /** Drop the files sent with this batch where they were let go: 0..1 of the picture. */
  | { batch: number; type: 'file-place'; x: number; y: number }
  | { id: number; type: 'file-cancel' }
  | { id: number; type: 'file-reveal' }
  | { input: ViewerInput; type: 'input' }
  | (StreamQuality & { type: 'quality' })
  /** Opens a foldable Simulator this far, from 0 (closed) to 180 (flat). */
  | { angle: number; type: 'hinge' }
  | { password: string; type: 'unlock' }
  | { type: 'keyframe' }
  | { samples: number[]; type: 'probe-result' };
