import type { AntigravityQuotaBucket } from '@lobechat/heterogeneous-agents/quota';
import { describe, expect, it } from 'vitest';

import { antigravityGroupLabel, toAntigravityWindow } from './antigravityQuotaView';

const now = 1_800_000_000_000;
const bucket: AntigravityQuotaBucket = {
  disabled: false,
  id: 'gemini-weekly',
  name: 'Weekly Limit Remaining',
  remainingAmount: null,
  remainingFraction: 0.6847,
  resetsAt: now + 1000,
  window: 'weekly',
};

describe('toAntigravityWindow', () => {
  it('maps the native remaining fraction to a shared window', () => {
    expect(toAntigravityWindow(bucket, now)).toEqual({
      resetsAt: now + 1000,
      usedPercent: expect.closeTo(31.53, 2),
      windowMinutes: 10_080,
    });
  });

  it('treats a bucket whose reset time has passed as refilled', () => {
    expect(toAntigravityWindow({ ...bucket, remainingFraction: 0.078 }, now + 1000)).toEqual({
      resetsAt: null,
      usedPercent: 0,
      windowMinutes: 10_080,
    });
  });

  it('keeps a small positive balance from reading as exhausted, and a real zero as zero', () => {
    expect(toAntigravityWindow({ ...bucket, remainingFraction: 0.0001 }, now)?.usedPercent).toBe(
      99,
    );
    expect(toAntigravityWindow({ ...bucket, remainingFraction: 0 }, now)?.usedPercent).toBe(100);
  });

  it('has no window for disabled buckets or buckets without a fraction', () => {
    expect(toAntigravityWindow({ ...bucket, disabled: true }, now)).toBeNull();
    expect(toAntigravityWindow({ ...bucket, remainingFraction: null }, now)).toBeNull();
  });
});

describe('antigravityGroupLabel', () => {
  it('names the native groups by model family', () => {
    expect(antigravityGroupLabel({ buckets: [bucket], name: 'Gemini Models' })).toBe('Gemini');
    expect(
      antigravityGroupLabel({
        buckets: [{ ...bucket, id: '3p-5h' }],
        name: 'Claude and GPT models',
      }),
    ).toBe('Claude/GPT');
    expect(antigravityGroupLabel({ buckets: [{ ...bucket, id: 'x' }], name: 'Flash Models' })).toBe(
      'Flash',
    );
  });
});
