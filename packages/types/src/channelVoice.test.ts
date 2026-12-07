import { describe, expect, it } from 'vitest';

import { channelVoiceDurationLabel } from './channelVoice';

describe('channelVoiceDurationLabel', () => {
  it('labels a length in whole seconds, never zero', () => {
    expect(channelVoiceDurationLabel(12_400)).toBe('12s');
    expect(channelVoiceDurationLabel(12_500)).toBe('13s');
    expect(channelVoiceDurationLabel(200)).toBe('1s');
  });
});
