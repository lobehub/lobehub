// Messages on the MessagePort between the stream host (utility process) and the viewer window.

export const STREAM_VIEWER_PORT_CHANNEL = 'streamViewerPort';

/** Viewer-side input, before the transport stamps a sequence number on it. */
export type ViewerInput =
  | { phase: 'down' | 'move' | 'up'; points: Array<{ x: number; y: number }>; t: 'touch' }
  | { code: string; phase: 'down' | 'up'; t: 'key' }
  | {
      name: 'home' | 'lock' | 'siri' | 'volumeDown' | 'volumeUp';
      phase: 'down' | 'up';
      t: 'button';
    };

export type HostToViewerMessage =
  | {
      codec: 'h264' | 'h265';
      /** Annex-B access unit, parameter sets in-band on keyframes. */
      data: ArrayBuffer;
      key: boolean;
      /** WebCodecs codec string derived from the SPS; present on keyframes. */
      codecString?: string;
      /** Wall clock (Date.now) when the host finished reassembling the access unit. */
      receivedWallMs: number;
      type: 'access-unit';
    }
  | {
      bitrate: number;
      /** Cumulative counters along the pipeline, so a stall shows which stage stopped. */
      counters: {
        captured: number;
        encoderDropped: number;
        keyframeRequests: number;
        queueDropped: number;
        received: number;
        sent: number;
      };
      encodeP50Ms: number;
      rttMs: number;
      type: 'stats';
    }
  | { message: string; type: 'error' };

export type ViewerToHostMessage =
  | { input: ViewerInput; type: 'input' }
  | { type: 'keyframe' }
  | { samples: number[]; type: 'probe-result' };
