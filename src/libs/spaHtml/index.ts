import { serializeForHtml } from '@/server/utils/serializeForHtml';

import {
  stylexDevRuntimeId,
  stylexProxiedDevCssModuleId,
} from '../../../plugins/vite/stylexDevCss';

export { buildAnalyticsConfig } from './analytics';

// VITE_DEV_PORT is injected by scripts/devStartupSequence.mts with the actual
// port of the Vite dev server it spawned; 9876 matches the standalone default.
export const resolveViteDevOrigin = () =>
  `http://localhost:${Number(process.env.VITE_DEV_PORT) || 9876}`;

const SERVER_CONFIG_PLACEHOLDER =
  /window\.__SERVER_CONFIG__\s*=\s*undefined;\s*\/\*\s*SERVER_CONFIG\s*\*\//;

// Chromium can fire beforeinstallprompt before the Get App page loads the installer.
const pwaInstallHead = `<script>
      window.__LOBE_PWA_INSTALL__ = { installed: false, promptEvent: null };
      window.addEventListener('beforeinstallprompt', (event) => {
        event.preventDefault();
        window.__LOBE_PWA_INSTALL__.promptEvent = event;
      });
      window.addEventListener('appinstalled', () => {
        window.__LOBE_PWA_INSTALL__.installed = true;
        window.__LOBE_PWA_INSTALL__.promptEvent = null;
      });
    </script>`;

async function rewriteViteAssetUrls(
  html: string,
  origin = resolveViteDevOrigin(),
): Promise<string> {
  const { parseHTML } = await import('linkedom');
  const { document } = parseHTML(html);

  let replacedStylexRuntime = false;
  document.querySelectorAll('script[src]').forEach((el: Element) => {
    const src = el.getAttribute('src');
    if (!src) return;
    // The unplugin runtime fetches its dev CSS path on the document origin.
    // Next serves that path, the fetch returns HTML, and the runtime disables the
    // link that rewrite below points at Vite.
    if (src.includes(stylexDevRuntimeId)) {
      el.remove();
      replacedStylexRuntime = true;
      return;
    }
    if (src.startsWith('/')) {
      el.setAttribute('src', `${origin}${src}`);
    }
  });

  document.querySelectorAll('link[href]').forEach((el: Element) => {
    const href = el.getAttribute('href');
    // Hono serves the web manifest on the document origin, not on Vite.
    if (href === '/manifest.webmanifest' && el.getAttribute('rel') === 'manifest') return;
    if (href && href.startsWith('/')) {
      el.setAttribute('href', `${origin}${href}`);
    }
  });

  document.querySelectorAll('script[type="module"]:not([src])').forEach((el: Element) => {
    const text = el.textContent || '';
    if (text.includes('/@')) {
      el.textContent = text.replaceAll(
        /from\s+["'](\/[@\w].*?)["']/g,
        (_match: string, p: string) => `from "${origin}${p}"`,
      );
    }
  });

  const workerPatch = document.createElement('script');
  workerPatch.textContent = `(function(){
var O=globalThis.Worker;
globalThis.Worker=function(u,o){
var h=typeof u==='string'?u:u instanceof URL?u.href:'';
if(h.startsWith('${origin}')){
var b=new Blob(['import "'+h+'";'],{type:'application/javascript'});
return new O(URL.createObjectURL(b),Object.assign({},o,{type:'module'}));
}return new O(u,o)};
globalThis.Worker.prototype=O.prototype;
})();`;
  const head = document.querySelector('head');
  if (head?.firstChild) {
    head.insertBefore(workerPatch, head.firstChild);
  }

  if (replacedStylexRuntime && head) {
    const stylexDevCss = document.createElement('script');
    stylexDevCss.setAttribute('type', 'module');
    stylexDevCss.setAttribute('src', `${origin}/@id/${stylexProxiedDevCssModuleId}`);
    head.appendChild(stylexDevCss);
  }

  return document.toString();
}

export async function fetchViteDevTemplate(
  pathname = '/',
  origin = resolveViteDevOrigin(),
): Promise<string> {
  const res = await fetch(`${origin}${pathname}`);
  const html = await res.text();

  return rewriteViteAssetUrls(html, origin);
}

const BODY_CLOSE = '</body>';

/**
 * Streams the shell, holding only its closing tags until the user's bootstrap
 * settles. The head (and its module preloads) leaves at once, so the bundle
 * downloads while the server computes the bootstrap; module scripts run only
 * after the document finishes parsing, so they always see it. The response
 * carries this user's data: never cache it.
 */
const streamWithBootstrap = (html: string, bootstrap: Promise<unknown>): Response => {
  const split = html.lastIndexOf(BODY_CLOSE);
  const [head, tail] = split === -1 ? [html, ''] : [html.slice(0, split), html.slice(split)];
  const encoder = new TextEncoder();
  // A client that leaves before the bootstrap settles cancels the stream; the
  // late write would throw from a detached promise and take the process down.
  let cancelled = false;

  const body = new ReadableStream<Uint8Array>({
    cancel() {
      cancelled = true;
    },
    start(controller) {
      controller.enqueue(encoder.encode(head));
      void bootstrap.then((data) => {
        if (cancelled) return;
        if (data !== undefined) {
          controller.enqueue(
            encoder.encode(
              `<script>window.__SPA_BOOTSTRAP__ = ${serializeForHtml(data)};</script>`,
            ),
          );
        }
        controller.enqueue(encoder.encode(tail));
        controller.close();
      });
    },
  });

  return new Response(body, {
    headers: {
      'Cache-Control': 'private, no-store',
      'content-type': 'text/html; charset=utf-8',
    },
  });
};

export function renderSpaHtml(
  template: string,
  options: {
    /**
     * The signed-in user's bootstrap, injected as `window.__SPA_BOOTSTRAP__`.
     * Must resolve (to `undefined` when there is none), never reject.
     */
    bootstrap?: Promise<unknown>;
    enablePwaInstall?: boolean;
    seoMeta: string;
    serverConfig: unknown;
  },
): Response {
  // Function replacers: a string replacement would expand `$&`, `$'` and `` $` `` in titles and config.
  let html = template.replace(
    SERVER_CONFIG_PLACEHOLDER,
    () => `window.__SERVER_CONFIG__ = ${serializeForHtml(options.serverConfig)};`,
  );

  html = html.replace('<!--SEO_META-->', () =>
    options.enablePwaInstall ? `${pwaInstallHead}\n    ${options.seoMeta}` : options.seoMeta,
  );
  html = html.replace('<!--ANALYTICS_SCRIPTS-->', '');

  if (options.bootstrap) return streamWithBootstrap(html, options.bootstrap);

  return new Response(html, {
    headers: {
      'Cache-Control': 'no-cache',
      'content-type': 'text/html; charset=utf-8',
    },
  });
}
