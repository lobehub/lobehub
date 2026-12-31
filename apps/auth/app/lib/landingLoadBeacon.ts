export const AUTH_RENDER_READY_HOOK = '__LOBE_AUTH_RENDER_READY__';

declare global {
  interface Window {
    [AUTH_RENDER_READY_HOOK]?: () => void;
  }
}

/**
 * Notify the inline landing-load beacon that the auth app has hydrated and
 * mounted on the client, emitting `app_render_ready` at most once.
 */
export const markAuthRenderReady = () => {
  if (typeof window === 'undefined') return;

  window[AUTH_RENDER_READY_HOOK]?.();
};

/**
 * Inline landing-to-app load funnel beacon injected in `<head>` immediately
 * after `SERVER_CONFIG_PLACEHOLDER`.
 *
 * Runs before the main JS bundle so `lh_cid` is persisted and HTML delivery
 * (`app_html_received`) is measured even if the client bundle fails to boot.
 * Because `apps/auth` prerenders HTML into `<body>`, observing `#root` children
 * would fire `app_render_ready` before client hydration; instead the inline
 * script registers a one-shot hook that `AuthAppShell` invokes on mount.
 */
export const LANDING_LOAD_BEACON_SCRIPT = `
(function () {
  try {
    var params = new URLSearchParams(location.search);
    var callbackParams;
    function getParam(name) {
      var value = params.get(name);
      if (value) return value;
      if (callbackParams === undefined) {
        var callbackUrl = params.get('callbackUrl');
        try {
          callbackParams = callbackUrl
            ? new URL(callbackUrl, location.origin).searchParams
            : null;
        } catch (e) {
          callbackParams = null;
        }
      }
      return callbackParams ? callbackParams.get(name) || '' : '';
    }
    var cid = getParam('lh_cid');
    if (!cid || !/^[\\w-]{1,128}$/.test(cid)) return;
    try {
      sessionStorage.setItem('lh_cid', cid);
    } catch (e) {}

    var serverConfig = typeof window === 'undefined' ? null : window.__SERVER_CONFIG__;
    var posthogConfig =
      serverConfig &&
      serverConfig.analyticsConfig &&
      serverConfig.analyticsConfig.posthog;
    if (!posthogConfig || !posthogConfig.key) return;

    function readCookieValues(name) {
      var prefix = name + '=';
      var out = [];
      var parts = (document.cookie || '').split(';');
      for (var i = 0; i < parts.length; i++) {
        var trimmed = parts[i].trim();
        if (trimmed.indexOf(prefix) === 0) out.push(trimmed.slice(prefix.length));
      }
      return out;
    }
    function isConsentAllowed() {
      var consentValues = readCookieValues('LOBE_COOKIE_CONSENT');
      var regionValues = readCookieValues('LOBE_CONSENT_REGION');
      var gpcEnabled = typeof navigator !== 'undefined' && navigator.globalPrivacyControl === true;
      return (
        !gpcEnabled &&
        consentValues.indexOf('rejected') === -1 &&
        (consentValues.indexOf('accepted') !== -1 ||
          (regionValues.indexOf('eea') === -1 && regionValues.indexOf('world') !== -1))
      );
    }
    if (!isConsentAllowed()) return;

    var RELAY_ENDPOINT = '/webapi/handoff';
    var PH_KEY = posthogConfig.key;
    function createEventId() {
      try {
        return crypto.randomUUID();
      } catch (e) {
        return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
      }
    }
    function toBase64Utf8(value) {
      var bytes = new TextEncoder().encode(value);
      var binary = '';
      for (var i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
      return btoa(binary);
    }
    function safeCurrentUrl() {
      try {
        var url = new URL(location.href);
        var safeParams = new URLSearchParams();
        var allowed = ['lh_cid', 'utm_content'];
        for (var i = 0; i < allowed.length; i++) {
          var value = getParam(allowed[i]);
          if (value) safeParams.set(allowed[i], value);
        }
        var query = safeParams.toString();
        return url.origin + url.pathname + (query ? '?' + query : '');
      } catch (e) {
        return location.origin + location.pathname;
      }
    }
    var currentUrl = safeCurrentUrl();
    function beacon(event) {
      try {
        if (!isConsentAllowed()) return;
        var payload = {
          event: event,
          properties: {
            $current_url: currentUrl,
            $process_person_profile: false,
            distinct_id: cid,
            lh_cid: cid,
            path: location.pathname,
            token: PH_KEY,
            utm_content: getParam('utm_content'),
          },
          uuid: createEventId(),
        };
        var body = 'data=' + encodeURIComponent(toBase64Utf8(JSON.stringify(payload)));
        var accepted = false;
        if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
          try {
            accepted = navigator.sendBeacon(
              RELAY_ENDPOINT,
              new Blob([body], { type: 'application/x-www-form-urlencoded' }),
            );
          } catch (e) {
            accepted = false;
          }
        }
        if (accepted) return;
        if (typeof fetch !== 'function') return;
        void fetch(RELAY_ENDPOINT, {
          body: body,
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          keepalive: true,
          method: 'POST',
          mode: 'same-origin',
        }).catch(function () {});
      } catch (e) {}
    }

    beacon('app_html_received');

    var fired = false;
    var stopTimer;
    function stopWatching() {
      if (typeof window !== 'undefined' && window.${AUTH_RENDER_READY_HOOK} === markRendered) {
        try {
          delete window.${AUTH_RENDER_READY_HOOK};
        } catch (e) {
          window.${AUTH_RENDER_READY_HOOK} = undefined;
        }
      }
      if (stopTimer) {
        clearTimeout(stopTimer);
        stopTimer = undefined;
      }
    }
    function markRendered() {
      if (fired) return;
      fired = true;
      stopWatching();
      requestAnimationFrame(function () {
        beacon('app_render_ready');
      });
    }
    stopTimer = setTimeout(function () {
      stopWatching();
    }, 60000);
    if (typeof window !== 'undefined') {
      window.${AUTH_RENDER_READY_HOOK} = markRendered;
    }
  } catch (e) {}
})();
`.trim();
