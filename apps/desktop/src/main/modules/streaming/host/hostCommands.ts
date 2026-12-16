import type { IceServerInput } from '../transport/iceServers';
import type { SignalMessage } from '../transport/signaling';

/** Commands the main process sends to the stream host utility process over its parentPort. */
export type HostCommand =
  | { type: 'attach-viewer' }
  /** Publisher and viewer in one process over localhost (M0 harness). */
  | { type: 'start-loopback' }
  /** One end of a real session; signaling flows through the main process and Device Gateway. */
  | { iceServers: IceServerInput[]; role: 'publisher' | 'viewer'; type: 'start' }
  | { message: SignalMessage; type: 'signal' }
  /** Ends the host; a viewer window is told `reason` first. */
  | { reason?: string; type: 'stop' };

/** Events the stream host sends back to the main process. */
export type HostEvent =
  | { message: SignalMessage; type: 'signal' }
  /** The PeerConnection state (`connected`, `disconnected`, `failed`, `closed`, …). */
  | { state: string; type: 'peer-state' }
  /** Synthesized by the main process when the utility process exits (crash or `stop`). */
  | { code: number; type: 'exited' };
