import vm from 'node:vm';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  AUTH_RENDER_READY_HOOK,
  LANDING_LOAD_BEACON_SCRIPT,
  markAuthRenderReady,
} from './landingLoadBeacon';

const decodeBeaconBody = async (body: unknown) => {
  const formBody = body instanceof Blob ? await body.text() : String(body);
  const encoded = new URLSearchParams(formBody).get('data');
  if (!encoded) throw new Error('Beacon payload is missing form-encoded data');
  return JSON.parse(Buffer.from(encoded, 'base64').toString('utf8')) as Record<string, unknown>;
};

const runBeaconScript = (
  locationHref = 'https://lobehub.com/signin?lh_cid=cid-1&utm_content=hero_get_started&code=SECRET&state=SECRET',
  posthogConfig: { host?: string; key?: string } | null = {
    host: 'https://app.posthog.com',
    key: 'posthog-key',
  },
  sendBeaconAccepted = true,
  privacy: { cookie?: string; globalPrivacyControl?: boolean } = {
    cookie: 'LOBE_CONSENT_REGION=world',
  },
) => {
  const beaconRequests: Array<{ body: unknown; endpoint: string }> = [];
  const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  const setItemMock = vi.fn();
  const clearTimeoutMock = vi.fn();
  let scheduledTimeout: { callback: () => void; ms: number } | undefined;
  const setTimeoutMock = vi.fn((callback: () => void, ms: number) => {
    scheduledTimeout = { callback, ms };
    return 42;
  });
  const windowObj: Record<string, unknown> = {
    __SERVER_CONFIG__: posthogConfig
      ? { analyticsConfig: { posthog: posthogConfig } }
      : undefined,
  };

  const sandbox = {
    Blob,
    TextEncoder,
    URL,
    URLSearchParams,
    btoa: (value: string) => Buffer.from(value, 'binary').toString('base64'),
    clearTimeout: clearTimeoutMock,
    crypto: { randomUUID: () => '11111111-1111-4111-8111-111111111111' },
    document: {
      cookie: privacy.cookie ?? '',
    },
    fetch: fetchMock,
    location: new URL(locationHref),
    navigator: {
      globalPrivacyControl: privacy.globalPrivacyControl,
      sendBeacon: vi.fn((endpoint: string, body: unknown) => {
        beaconRequests.push({ body, endpoint });
        return sendBeaconAccepted;
      }),
    },
    requestAnimationFrame: (callback: () => void) => callback(),
    sessionStorage: { setItem: setItemMock },
    setTimeout: setTimeoutMock,
    window: windowObj,
  };

  vm.runInNewContext(LANDING_LOAD_BEACON_SCRIPT, sandbox);

  return {
    beaconRequests,
    clearTimeoutMock,
    fetchMock,
    getScheduledTimeout: () => scheduledTimeout,
    setItemMock,
    setTimeoutMock,
    windowObj,
  };
};

describe('LANDING_LOAD_BEACON_SCRIPT', () => {
  afterEach(() => {
    delete window[AUTH_RENDER_READY_HOOK];
  });

  it('persists lh_cid, relays redacted app_html_received, and emits app_render_ready once on hydration', async () => {
    const { beaconRequests, clearTimeoutMock, setItemMock, windowObj } = runBeaconScript();

    expect(setItemMock).toHaveBeenCalledWith('lh_cid', 'cid-1');
    expect(beaconRequests).toHaveLength(1);
    expect(beaconRequests[0]?.endpoint).toBe('/api/handoff');

    const htmlPayload = await decodeBeaconBody(beaconRequests[0]?.body);
    expect(htmlPayload).toMatchObject({
      event: 'app_html_received',
      properties: {
        $current_url: 'https://lobehub.com/signin?lh_cid=cid-1&utm_content=hero_get_started',
        $process_person_profile: false,
        distinct_id: 'cid-1',
        lh_cid: 'cid-1',
        path: '/signin',
        token: 'posthog-key',
        utm_content: 'hero_get_started',
      },
      uuid: '11111111-1111-4111-8111-111111111111',
    });
    expect(JSON.stringify(htmlPayload)).not.toContain('SECRET');
    expect(LANDING_LOAD_BEACON_SCRIPT).not.toContain('us.i.posthog.com');
    expect(LANDING_LOAD_BEACON_SCRIPT).not.toContain('documentElement');

    const hook = windowObj[AUTH_RENDER_READY_HOOK] as (() => void) | undefined;
    expect(typeof hook).toBe('function');

    hook?.();
    hook?.();

    expect(beaconRequests).toHaveLength(2);
    expect(clearTimeoutMock).toHaveBeenCalledWith(42);
    expect(windowObj[AUTH_RENDER_READY_HOOK]).toBeUndefined();

    const renderPayload = await decodeBeaconBody(beaconRequests[1]?.body);
    expect(renderPayload).toMatchObject({
      event: 'app_render_ready',
      properties: {
        $current_url: 'https://lobehub.com/signin?lh_cid=cid-1&utm_content=hero_get_started',
        distinct_id: 'cid-1',
        lh_cid: 'cid-1',
        path: '/signin',
        token: 'posthog-key',
        utm_content: 'hero_get_started',
      },
    });
  });

  it('extracts lh_cid and utm_content from callbackUrl while redacting callbackUrl and secrets', async () => {
    const callbackUrl = encodeURIComponent(
      '/?lh_cid=cid-from-callback&utm_content=hero_get_started',
    );
    const { beaconRequests, setItemMock } = runBeaconScript(
      `https://lobehub.com/signin?callbackUrl=${callbackUrl}&code=SECRET&state=SECRET`,
    );

    expect(setItemMock).toHaveBeenCalledWith('lh_cid', 'cid-from-callback');
    expect(beaconRequests).toHaveLength(1);

    const payload = await decodeBeaconBody(beaconRequests[0]?.body);
    expect(payload).toMatchObject({
      event: 'app_html_received',
      properties: {
        $current_url:
          'https://lobehub.com/signin?lh_cid=cid-from-callback&utm_content=hero_get_started',
        lh_cid: 'cid-from-callback',
        path: '/signin',
        utm_content: 'hero_get_started',
      },
    });
    expect(JSON.stringify(payload)).not.toContain('callbackUrl');
    expect(JSON.stringify(payload)).not.toContain('SECRET');
  });

  it('cleans up the render-ready hook after 60s when hydration never fires', () => {
    const { beaconRequests, getScheduledTimeout, windowObj } = runBeaconScript();

    const timer = getScheduledTimeout();
    expect(timer?.ms).toBe(60_000);
    expect(typeof windowObj[AUTH_RENDER_READY_HOOK]).toBe('function');

    timer?.callback();

    expect(windowObj[AUTH_RENDER_READY_HOOK]).toBeUndefined();
    expect(beaconRequests).toHaveLength(1);
  });

  it('falls back to keepalive fetch when sendBeacon returns false', () => {
    const { fetchMock } = runBeaconScript(
      'https://lobehub.com/signin?lh_cid=cid-1',
      { key: 'posthog-key' },
      false,
    );

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/handoff',
      expect.objectContaining({
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        keepalive: true,
        method: 'POST',
        mode: 'same-origin',
      }),
    );
  });

  it('persists lh_cid but skips sending when PostHog is not configured', () => {
    const { beaconRequests, setItemMock, windowObj } = runBeaconScript(
      'https://lobehub.com/signin?lh_cid=cid-1',
      null,
    );

    expect(setItemMock).toHaveBeenCalledWith('lh_cid', 'cid-1');
    expect(beaconRequests).toEqual([]);
    expect(windowObj[AUTH_RENDER_READY_HOOK]).toBeUndefined();
  });

  it('does nothing when lh_cid is absent', () => {
    const { beaconRequests, setItemMock, windowObj } = runBeaconScript(
      'https://lobehub.com/signin',
    );

    expect(setItemMock).not.toHaveBeenCalled();
    expect(beaconRequests).toEqual([]);
    expect(windowObj[AUTH_RENDER_READY_HOOK]).toBeUndefined();
  });

  it('allows beacon in EEA when consent is explicitly accepted', async () => {
    const { beaconRequests } = runBeaconScript(
      'https://lobehub.com/signin?lh_cid=cid-1',
      { key: 'posthog-key' },
      true,
      { cookie: 'LOBE_CONSENT_REGION=eea; LOBE_COOKIE_CONSENT=accepted' },
    );

    expect(beaconRequests).toHaveLength(1);
    const payload = await decodeBeaconBody(beaconRequests[0]?.body);
    expect(payload.event).toBe('app_html_received');
  });

  it.each([
    { cookie: '', gpc: false, label: 'unresolved consent region' },
    { cookie: 'LOBE_CONSENT_REGION=eea', gpc: false, label: 'EEA without explicit opt-in' },
    {
      cookie: 'LOBE_CONSENT_REGION=world; LOBE_COOKIE_CONSENT=rejected',
      gpc: false,
      label: 'explicitly rejected consent',
    },
    {
      cookie: 'LOBE_CONSENT_REGION=world; LOBE_COOKIE_CONSENT=accepted',
      gpc: true,
      label: 'Global Privacy Control overriding prior acceptance',
    },
  ])('blocks beacon for $label while keeping lh_cid in sessionStorage', ({ cookie, gpc }) => {
    const { beaconRequests, fetchMock, setItemMock, windowObj } = runBeaconScript(
      'https://lobehub.com/signin?lh_cid=cid-1',
      { key: 'posthog-key' },
      true,
      { cookie, globalPrivacyControl: gpc },
    );

    expect(setItemMock).toHaveBeenCalledWith('lh_cid', 'cid-1');
    expect(beaconRequests).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(windowObj[AUTH_RENDER_READY_HOOK]).toBeUndefined();
  });
});

describe('markAuthRenderReady', () => {
  afterEach(() => {
    delete window[AUTH_RENDER_READY_HOOK];
  });

  it('invokes the installed render-ready hook when present and no-ops otherwise', () => {
    expect(() => markAuthRenderReady()).not.toThrow();

    const spy = vi.fn();
    window[AUTH_RENDER_READY_HOOK] = spy;

    markAuthRenderReady();
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
