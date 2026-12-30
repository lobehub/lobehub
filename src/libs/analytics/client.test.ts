import { beforeEach, describe, expect, it, vi } from 'vitest';

import { __testing, analyticsClient, loadAnalytics } from './client';
import { dropTextlessAutocaptureClick } from './posthogBeforeSend';

const fake = vi.hoisted(() => ({
  getProvider: vi.fn(),
  identify: vi.fn(),
  initialize: vi.fn().mockResolvedValue(undefined),
  setGlobalContext: vi.fn(),
  track: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@lobehub/analytics', () => ({ createSingletonAnalytics: vi.fn(() => fake) }));

const config = {
  ga4: { enabled: false, measurementId: '' },
  posthog: { enabled: false, host: '', key: '' },
  xAds: { enabled: false, pixelId: '' },
} as Parameters<typeof loadAnalytics>[0];

describe('analytics client', () => {
  beforeEach(() => {
    __testing.reset();
    vi.clearAllMocks();
  });

  it('queues events fired before the library loads and flushes them in order', async () => {
    void analyticsClient.track({ name: 'first' });
    analyticsClient.identify('u1', { email: 'a@b.c' });
    void analyticsClient.track({ name: 'second' });

    expect(fake.track).not.toHaveBeenCalled();

    await loadAnalytics(config);

    expect(fake.track.mock.calls.map(([event]) => event.name)).toEqual(['first', 'second']);
    expect(fake.identify).toHaveBeenCalledWith('u1', { email: 'a@b.c' });
  });

  it('forwards directly once loaded', async () => {
    await loadAnalytics(config);
    await analyticsClient.track({ name: 'live' });

    expect(fake.track).toHaveBeenCalledWith({ name: 'live' });
  });

  it('runs the cost filter before any configured posthog before_send', async () => {
    const custom = vi.fn((event) => event);
    const { createSingletonAnalytics } = await import('@lobehub/analytics');
    const create = vi.mocked(createSingletonAnalytics);

    await loadAnalytics({ ...config, posthog: { ...config.posthog, before_send: custom } });

    const beforeSend = create.mock.calls[0][0].providers.posthog?.before_send;
    expect(Array.isArray(beforeSend) && beforeSend.length).toBe(2);
    expect((beforeSend as unknown[])[0]).toBe(dropTextlessAutocaptureClick);
    expect((beforeSend as unknown[])[1]).toBe(custom);
  });

  it('loads the library only once', async () => {
    await Promise.all([loadAnalytics(config), loadAnalytics(config)]);

    expect(fake.initialize).toHaveBeenCalledTimes(1);
  });
});
