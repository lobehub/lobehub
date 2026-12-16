export type VideoCodec = 'h264' | 'hevc';

export interface SimulatorStreamOptions {
  /** Target bitrate in bits per second. Defaults to 8 Mbps. */
  bitrate?: number;
  codec?: VideoCodec;
  /** Defaults to /Applications/Xcode.app/Contents/Developer; pass `xcode-select -p`. */
  developerDir?: string;
  frameRate?: number;
  /** Low-latency rate control (VideoToolbox rtvc encoders). Defaults to true. */
  lowLatency?: boolean;
  udid: string;
}

export interface EncodedVideoFrame {
  /** Monotonic host clock (mach_absolute_time) in microseconds when the frame was captured. */
  captureUs: number;
  /** AVCC access unit: each NAL unit is prefixed by its 4-byte big-endian length. */
  data: Buffer;
  encodedUs: number;
  height: number;
  key: boolean;
  /** Raw parameter-set NAL units (SPS/PPS, or VPS/SPS/PPS for HEVC); present on keyframes. */
  paramSets?: Buffer[];
  width: number;
}

export type SimulatorStreamEvent = {
  height: number;
  surfaceId: number;
  type: 'surface';
  width: number;
};

export interface SimulatorStream {
  close: () => void;
  requestKeyframe: () => void;
  setBitrate: (bitsPerSecond: number) => void;
  stats: () => { encoderDropped: number; queueDropped: number };
}

export function isSupported(): boolean;

export function openSimulatorStream(
  options: SimulatorStreamOptions,
  handlers: {
    onEvent?: (event: SimulatorStreamEvent) => void;
    onFrame: (frame: EncodedVideoFrame) => void;
  },
): SimulatorStream;
