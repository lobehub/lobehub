// @vitest-environment node
import { runInNewContext } from 'node:vm';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { stylexProxiedDevCssModuleId } from '../../../plugins/vite/stylexDevCss';
import { buildAnalyticsConfig, fetchViteDevTemplate, renderSpaHtml } from '.';

describe('renderSpaHtml', () => {
  it('injects server config, seo meta and strips the analytics placeholder', async () => {
    const template = [
      '<html><head>',
      '<!--SEO_META-->',
      '<script>window.__SERVER_CONFIG__ = undefined; /* SERVER_CONFIG */</script>',
      '</head><body><!--ANALYTICS_SCRIPTS--></body></html>',
    ].join('\n');

    const res = renderSpaHtml(template, {
      seoMeta: '<title>Hi</title>',
      serverConfig: { enableOIDC: true },
    });
    const html = await res.text();

    expect(html).toContain('window.__SERVER_CONFIG__ = {"enableOIDC":true};');
    expect(html).toContain('<title>Hi</title>');
    expect(html).not.toContain('rel="manifest"');
    expect(html).not.toContain('SEO_META');
    expect(html).not.toContain('ANALYTICS_SCRIPTS');
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('Cache-Control')).toBe('no-cache');
  });

  it('captures an install prompt before the app loads and clears it on install', async () => {
    const template =
      '<html><head><!--SEO_META--><script type="module" src="/app.js"></script></head></html>';
    const seoMeta = "<title>Price $& $' $`</title>";
    const response = renderSpaHtml(template, {
      enablePwaInstall: true,
      seoMeta,
      serverConfig: {},
    });
    const html = await response.text();
    const head = html.split('<script type="module"')[0];
    const script = head.match(/<script>([\s\S]*?)<\/script>/)?.[1];

    expect(head).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(head).toContain(seoMeta);
    expect(script).toBeDefined();

    const window = new EventTarget();
    runInNewContext(script!, { window });
    const prompt = new Event('beforeinstallprompt', { cancelable: true });
    window.dispatchEvent(prompt);

    expect(prompt.defaultPrevented).toBe(true);
    expect(window).toHaveProperty('__LOBE_PWA_INSTALL__.promptEvent', prompt);

    window.dispatchEvent(new Event('appinstalled'));

    expect(window).toHaveProperty('__LOBE_PWA_INSTALL__', { installed: true, promptEvent: null });
  });

  it('escapes script-breaking sequences in the server config', async () => {
    const template = 'window.__SERVER_CONFIG__ = undefined; /* SERVER_CONFIG */';
    const res = renderSpaHtml(template, {
      seoMeta: '',
      serverConfig: { html: '</script><script>alert(1)</script>' },
    });

    expect(await res.text()).not.toContain('</script>');
  });

  it('inserts values that contain replacement patterns verbatim', async () => {
    const template = [
      '<head><!--SEO_META-->',
      '<script>window.__SERVER_CONFIG__ = undefined; /* SERVER_CONFIG */</script></head>',
    ].join('\n');
    const res = renderSpaHtml(template, {
      seoMeta: "<title>Price $& $' $`</title>",
      serverConfig: { note: "$& $' $`" },
    });
    const html = await res.text();

    expect(html).toContain("<title>Price $& $' $`</title>");
    const config = /window\.__SERVER_CONFIG__ = (\{.*?\});/.exec(html)?.[1];
    expect(JSON.parse(config!)).toEqual({ note: "$& $' $`" });
  });
});

describe('fetchViteDevTemplate', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads StyleX dev CSS from the Vite origin', async () => {
    const html = [
      '<html><head>',
      '<script type="module" src="/@id/virtual:stylex:runtime"></script>',
      '<link rel="stylesheet" href="/virtual:stylex.css" />',
      '<script type="module" src="/@vite/client"></script>',
      '</head><body></body></html>',
    ].join('');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(html, { headers: { 'content-type': 'text/html' } })),
    );

    const result = await fetchViteDevTemplate('/', 'http://localhost:9876');

    expect(result).not.toContain('virtual:stylex:runtime');
    expect(result).toContain('http://localhost:9876/virtual:stylex.css');
    expect(result).toContain(`http://localhost:9876/@id/${stylexProxiedDevCssModuleId}`);
    expect(result).toContain('http://localhost:9876/@vite/client');
  });
});

describe('buildAnalyticsConfig', () => {
  afterEach(() => {
    delete process.env.NEXT_PUBLIC_DESKTOP_PROJECT_ID;
    delete process.env.NEXT_PUBLIC_DESKTOP_UMAMI_BASE_URL;
  });

  it('includes desktop analytics only when opted in', () => {
    process.env.NEXT_PUBLIC_DESKTOP_PROJECT_ID = 'pid';
    process.env.NEXT_PUBLIC_DESKTOP_UMAMI_BASE_URL = 'https://umami.example.com';

    expect(buildAnalyticsConfig().desktop).toBeUndefined();
    expect(buildAnalyticsConfig({ desktop: true }).desktop).toEqual({
      baseUrl: 'https://umami.example.com',
      projectId: 'pid',
    });
  });
});
