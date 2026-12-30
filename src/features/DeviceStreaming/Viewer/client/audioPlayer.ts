// Plays the stream's sound: Opus packets decoded with WebCodecs, scheduled back to back about 40 ms
// ahead on a Web Audio clock. Video is never delayed to match; the two may drift tens of ms apart.
import { AudioPlayout } from '@lobechat/electron-client-ipc/streaming';

const SAMPLE_RATE = 48_000;
const CHANNELS = 2;
const PACKET_US = 20_000;

export interface AudioSummary {
  dropped: number;
  levelDb: number;
  played: number;
}

export class AudioPlayer {
  /** Chunks played and dropped (late or over the playout bound) in the current second. */
  private readonly metrics: AudioSummary = { dropped: 0, levelDb: -Infinity, played: 0 };

  private context?: AudioContext;
  private decoder?: AudioDecoder;
  private readonly playout = new AudioPlayout();
  private timestamp = 0;
  private sumSquares = 0;
  private samples = 0;

  constructor(private readonly onError: (message: string) => void) {}

  push(data: ArrayBuffer) {
    this.context ??= new AudioContext({ latencyHint: 'interactive', sampleRate: SAMPLE_RATE });
    if (!this.decoder) {
      const decoder = new AudioDecoder({
        error: (error) => {
          this.onError(`audio decoder: ${error.message}`);
          this.decoder = undefined;
        },
        output: (audio) => this.play(audio),
      });
      decoder.configure({ codec: 'opus', numberOfChannels: CHANNELS, sampleRate: SAMPLE_RATE });
      this.decoder = decoder;
    }
    this.decoder.decode(
      new EncodedAudioChunk({ data, timestamp: (this.timestamp += PACKET_US), type: 'key' }),
    );
  }

  /** Sound was turned off: whatever is queued plays out, the next sound starts a fresh queue. */
  stop() {
    this.playout.reset();
  }

  close() {
    if (this.decoder?.state !== 'closed') this.decoder?.close();
    void this.context?.close();
    this.decoder = undefined;
    this.context = undefined;
  }

  /** Rolls the per-second numbers over; call once a second. */
  tick(): AudioSummary {
    this.metrics.levelDb =
      this.samples > 0 ? 10 * Math.log10(this.sumSquares / this.samples) : -Infinity;
    this.sumSquares = 0;
    this.samples = 0;
    const summary = { ...this.metrics };
    this.metrics.dropped = 0;
    this.metrics.played = 0;
    return summary;
  }

  private play(audio: AudioData) {
    const context = this.context;
    if (!context) {
      audio.close();
      return;
    }
    const buffer = context.createBuffer(
      audio.numberOfChannels,
      audio.numberOfFrames,
      audio.sampleRate,
    );
    for (let channel = 0; channel < audio.numberOfChannels; channel++) {
      audio.copyTo(buffer.getChannelData(channel), { format: 'f32-planar', planeIndex: channel });
    }
    audio.close();
    for (const sample of buffer.getChannelData(0)) this.sumSquares += sample * sample;
    this.samples += buffer.length;

    const start = this.playout.place(context.currentTime, buffer.duration);
    if (start === undefined) {
      this.metrics.dropped++;
      return;
    }
    const node = context.createBufferSource();
    node.buffer = buffer;
    node.connect(context.destination);
    node.start(start);
    this.metrics.played++;
  }
}
