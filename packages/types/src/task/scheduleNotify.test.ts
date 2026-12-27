import { describe, expect, it } from 'vitest';

import { readScheduleNotifyOnSuccess } from './index';

describe('readScheduleNotifyOnSuccess', () => {
  it('defaults to on without a Channel delivery or an explicit switch', () => {
    expect(readScheduleNotifyOnSuccess(undefined)).toBe(true);
    expect(readScheduleNotifyOnSuccess(null)).toBe(true);
    expect(readScheduleNotifyOnSuccess({})).toBe(true);
    expect(readScheduleNotifyOnSuccess({ schedule: {} })).toBe(true);
  });

  it('keeps an explicit switch, whatever the Channel delivery', () => {
    expect(readScheduleNotifyOnSuccess({ schedule: { notifyOnSuccess: true } })).toBe(true);
    expect(readScheduleNotifyOnSuccess({ schedule: { notifyOnSuccess: false } })).toBe(false);

    const delivered = { delivery: { channelId: 'chn_1', threadId: null } };
    expect(readScheduleNotifyOnSuccess({ ...delivered, schedule: { notifyOnSuccess: true } })).toBe(
      true,
    );
    expect(
      readScheduleNotifyOnSuccess({ ...delivered, schedule: { notifyOnSuccess: false } }),
    ).toBe(false);
  });

  it('defaults to off when results post to a Channel and no switch was set', () => {
    expect(readScheduleNotifyOnSuccess({ delivery: { channelId: 'chn_1', threadId: null } })).toBe(
      false,
    );
    expect(
      readScheduleNotifyOnSuccess({
        delivery: { channelId: 'chn_1', threadId: 'cht_1' },
        schedule: {},
      }),
    ).toBe(false);
  });

  it('treats a malformed delivery as no delivery', () => {
    expect(readScheduleNotifyOnSuccess({ delivery: {} })).toBe(true);
    expect(readScheduleNotifyOnSuccess({ delivery: { channelId: '   ' } })).toBe(true);
    expect(readScheduleNotifyOnSuccess({ delivery: null })).toBe(true);
    expect(readScheduleNotifyOnSuccess({ delivery: 'chn_1' })).toBe(true);
  });
});
