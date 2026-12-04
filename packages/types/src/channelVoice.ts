/**
 * `metadata.voice` of a `voice` message: a recording sent like a chat app's voice note. The audio
 * is the message's one attachment; `content` holds its transcript, so every reader that does not
 * play audio (lists, search, the model's history, CLI Agents) still reads it as text.
 */
export interface ChannelMessageVoice {
  /** Length of the recording, in milliseconds. */
  durationMs: number;
  /**
   * Amplitudes from 0 to 1, oldest first, a bounded number of them, for drawing the bubble
   * without downloading the audio.
   */
  waveform: number[];
}

/** A recording's length as the model reads it, e.g. `12s`; never `0s`. */
export const channelVoiceDurationLabel = (durationMs: number) =>
  `${Math.max(1, Math.round(durationMs / 1000))}s`;
