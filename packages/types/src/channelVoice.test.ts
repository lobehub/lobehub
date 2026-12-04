import { describe, expect, it } from 'vitest';

import { CHANNEL_MESSAGE_KINDS } from './channelAsk';
import {
  CHANNEL_VOICE_LIMITS,
  channelMessageVoice,
  channelVoiceDurationLabel,
  isValidChannelVoice,
} from './channelVoice';

describe('channel voice messages', () => {
  it('is a message kind', () => {
    expect(CHANNEL_MESSAGE_KINDS).toContain('voice');
  });

  it('reads `metadata.voice`, and nothing from a message without one', () => {
    expect(channelMessageVoice({ voice: { durationMs: 1200, waveform: [0, 0.5, 1] } })).toEqual({
      durationMs: 1200,
      waveform: [0, 0.5, 1],
    });
    expect(channelMessageVoice(null)).toBeUndefined();
    expect(channelMessageVoice({ card: {} })).toBeUndefined();
    expect(channelMessageVoice({ voice: { durationMs: 0 } })).toBeUndefined();
    expect(channelMessageVoice({ voice: { durationMs: '12' } })).toBeUndefined();
  });

  it('repairs a malformed waveform rather than dropping the recording', () => {
    expect(channelMessageVoice({ voice: { durationMs: 1200 } })).toEqual({
      durationMs: 1200,
      waveform: [],
    });
    expect(
      channelMessageVoice({
        voice: {
          durationMs: 1200,
          waveform: [-1, 2, 'x', 0.5, ...Array.from({ length: 70 }, () => 0.1)],
        },
      })?.waveform,
    ).toEqual([0, 1, 0.5, ...Array.from({ length: 61 }, () => 0.1)]);
  });

  it('accepts only a recording within the limits', () => {
    const ok = { durationMs: CHANNEL_VOICE_LIMITS.maxDurationMs, waveform: [0, 1] };
    expect(isValidChannelVoice(ok)).toBe(true);
    expect(isValidChannelVoice({ ...ok, durationMs: 1 })).toBe(true);
    expect(isValidChannelVoice({ ...ok, durationMs: 0 })).toBe(false);
    expect(isValidChannelVoice({ ...ok, durationMs: ok.durationMs + 1 })).toBe(false);
    expect(isValidChannelVoice({ ...ok, durationMs: 10.5 })).toBe(false);
    expect(isValidChannelVoice({ ...ok, waveform: [Number.NaN] })).toBe(false);
    expect(isValidChannelVoice({ ...ok, waveform: [1.01] })).toBe(false);
    expect(
      isValidChannelVoice({
        ...ok,
        waveform: Array.from({ length: CHANNEL_VOICE_LIMITS.waveformLength + 1 }, () => 0),
      }),
    ).toBe(false);
  });

  it('labels a length in whole seconds, never zero', () => {
    expect(channelVoiceDurationLabel(12_400)).toBe('12s');
    expect(channelVoiceDurationLabel(12_500)).toBe('13s');
    expect(channelVoiceDurationLabel(200)).toBe('1s');
  });
});
