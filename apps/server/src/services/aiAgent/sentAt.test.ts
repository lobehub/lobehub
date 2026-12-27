import { describe, expect, it } from 'vitest';

import { followUpsSentAt, resolveSentAt, timezoneFromSettings } from './sentAt';

const now = new Date('2026-12-11T15:52:07Z');

describe('resolveSentAt', () => {
  it("stamps the time in the sender's timezone", async () => {
    await expect(
      resolveSentAt(async () => ({ general: { timezone: 'Asia/Shanghai' } }), now),
    ).resolves.toEqual({ time: '2026-12-11T23:52:07+08:00', timezone: 'Asia/Shanghai' });
  });

  it('stamps UTC when the sender has no timezone', async () => {
    await expect(resolveSentAt(async () => undefined, now)).resolves.toEqual({
      time: '2026-12-11T15:52:07+00:00',
      timezone: 'UTC',
    });
  });

  it('still stamps the time when the settings read fails', async () => {
    await expect(
      resolveSentAt(async () => {
        throw new Error('db down');
      }, now),
    ).resolves.toEqual({ time: '2026-12-11T15:52:07+00:00', timezone: 'UTC' });
  });
});

describe('timezoneFromSettings', () => {
  it('reads the general timezone setting', () => {
    expect(timezoneFromSettings({ general: { timezone: 'Europe/Paris' } })).toBe('Europe/Paris');
    expect(timezoneFromSettings({ general: {} })).toBeUndefined();
    expect(timezoneFromSettings(undefined)).toBeUndefined();
  });
});

describe('followUpsSentAt', () => {
  it('takes the latest follow-up, when the merged message was complete', () => {
    expect(
      followUpsSentAt([{ createdAt: 3000 }, { createdAt: 5000 }, { createdAt: 4000 }]),
    ).toEqual(new Date(5000));
  });
});
