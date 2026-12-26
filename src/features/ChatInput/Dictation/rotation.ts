import { REALTIME_ASR_AUDIO, REALTIME_ASR_EXTENDED_LIMITS, REALTIME_ASR_LIMITS } from './contract';

/**
 * A v1 Gateway session is frozen at 60 seconds of audio, so when Cloud does
 * not grant the 5 minute profile, a longer dictation is relayed across
 * consecutive sessions while the microphone keeps running. The next session is warmed up ahead of time and the
 * handover waits for a natural pause (a `transcript.final`) when it can.
 */
const framesFor = (ms: number) => Math.floor(ms / REALTIME_ASR_AUDIO.frameDurationMs);

export const DICTATION_MAX_DURATION_MS = 5 * 60_000;

/** Single-session ceiling when the Gateway cannot relay (legacy start). */
export const DICTATION_SINGLE_SESSION_MAX_MS =
  REALTIME_ASR_LIMITS.maxSessionMs - 2 * REALTIME_ASR_AUDIO.frameDurationMs;

/** A Gateway session granted the 5 minute profile stops just short of its own limit. */
export const DICTATION_EXTENDED_SESSION_MAX_MS =
  REALTIME_ASR_EXTENDED_LIMITS.maxSessionMs - 2 * REALTIME_ASR_AUDIO.frameDurationMs;

export const DICTATION_ROTATION = {
  /** Hand over at the first pause once a session has carried this much audio. */
  handoverAfterFrames: framesFor(45_000),
  /** Hand over regardless of speech before the Gateway frame budget runs out. */
  hardHandoverFrames: framesFor(REALTIME_ASR_LIMITS.maxSessionMs - 4000),
  /** Admit and warm the next session this far into the current one. */
  prewarmAfterFrames: framesFor(30_000),
  totalFrames: framesFor(DICTATION_MAX_DURATION_MS),
  singleSessionFrames: framesFor(DICTATION_SINGLE_SESSION_MAX_MS),
  extendedSessionFrames: framesFor(DICTATION_EXTENDED_SESSION_MAX_MS),
} as const;
