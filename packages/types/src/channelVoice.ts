import type { ChannelMessageMetadata } from './channel';

/** Bounds of a voice message (`metadata.voice`), checked when it is sent. */
export const CHANNEL_VOICE_LIMITS = {
  /** Longest recording, in milliseconds. */
  maxDurationMs: 300_000,
  /** Most amplitude samples a waveform holds. */
  waveformLength: 64,
} as const;

/**
 * `metadata.voice` of a `voice` message: a recording sent like a chat app's voice note. The audio
 * is the message's one attachment; `content` holds its transcript, so every reader that does not
 * play audio (lists, search, the model's history, CLI Agents) still reads it as text.
 */
export interface ChannelMessageVoice {
  /** Length of the recording, in milliseconds. */
  durationMs: number;
  /**
   * Amplitudes from 0 to 1, oldest first, at most `CHANNEL_VOICE_LIMITS.waveformLength` of them,
   * for drawing the bubble without downloading the audio.
   */
  waveform: number[];
}

/** Whether a voice payload a client sent is within `CHANNEL_VOICE_LIMITS`. */
export const isValidChannelVoice = (voice: ChannelMessageVoice) =>
  Number.isSafeInteger(voice.durationMs) &&
  voice.durationMs >= 1 &&
  voice.durationMs <= CHANNEL_VOICE_LIMITS.maxDurationMs &&
  Array.isArray(voice.waveform) &&
  voice.waveform.length <= CHANNEL_VOICE_LIMITS.waveformLength &&
  voice.waveform.every((sample) => typeof sample === 'number' && sample >= 0 && sample <= 1);

/** `metadata.voice` of a voice message, or undefined for anything else. */
export const channelMessageVoice = (
  metadata: ChannelMessageMetadata | null | undefined,
): ChannelMessageVoice | undefined => {
  const voice = metadata?.voice as Partial<ChannelMessageVoice> | undefined;
  const durationMs = voice?.durationMs;
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs <= 0) return;
  const waveform = Array.isArray(voice?.waveform) ? voice.waveform : [];
  return {
    durationMs,
    waveform: waveform
      .filter((sample): sample is number => typeof sample === 'number' && Number.isFinite(sample))
      .slice(0, CHANNEL_VOICE_LIMITS.waveformLength)
      .map((sample) => Math.min(1, Math.max(0, sample))),
  };
};

/** A recording's length as the model reads it, e.g. `12s`; never `0s`. */
export const channelVoiceDurationLabel = (durationMs: number) =>
  `${Math.max(1, Math.round(durationMs / 1000))}s`;
