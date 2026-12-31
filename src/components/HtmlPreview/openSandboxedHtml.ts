import { applyHtmlPreviewBaseUrl } from './applyBaseUrl';

export interface OpenSandboxedHtmlParams {
  baseUrl?: string;
  html: string;
  title?: string;
}

const escapeHtmlText = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

const escapeHtmlAttr = (value: string): string =>
  value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

/**
 * Open untrusted HTML in a new browser tab inside a sandboxed iframe wrapper
 * (without `allow-same-origin`), so the top-level `blob:` document never runs
 * untrusted markup in the app origin.
 */
export const openSandboxedHtmlInBrowser = ({ baseUrl, html, title }: OpenSandboxedHtmlParams) => {
  const preparedHtml = baseUrl ? applyHtmlPreviewBaseUrl(html, baseUrl) : html;
  const srcdoc = escapeHtmlAttr(preparedHtml);
  const rawFilename = (title ?? '').split(/[/\\]/).at(-1) ?? '';
  const safeTitle = escapeHtmlText(rawFilename);
  const shell = `<!doctype html><title>${safeTitle}</title><style>html,body{margin:0;height:100%}iframe{display:block;width:100%;height:100%;border:0}</style><iframe sandbox="allow-scripts allow-modals allow-popups" srcdoc="${srcdoc}"></iframe>`;
  const url = URL.createObjectURL(new Blob([shell], { type: 'text/html' }));
  window.open(url, '_blank', 'noopener,noreferrer');
  // Revoking immediately can abort the new window's document load — defer it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
};
