import { readFileSync } from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const SAMPLE_HTML = `<body>
    <div id="loading-screen">
      <div id="loading-brand" aria-label="Loading" role="status">
        <svg fill="currentColor" height="40" viewBox="0 0 940 320" xmlns="http://www.w3.org/2000/svg">
          <title>LobeHub</title>
          <path d="M15 240.035V87.172h39.24V205.75h66.192v34.285H15z" />
        </svg>
      </div>
    </div>
    <div id="root" style="height: 100%"></div>
  </body>`;

const loadHandler = async () => {
  const { customBrandingLoadingScreen } = await import('./customBrandingLoadingScreen');
  const plugin = customBrandingLoadingScreen();
  return (plugin.transformIndexHtml as { handler: (html: string) => string }).handler;
};

describe('customBrandingLoadingScreen', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('keeps the default LobeHub wordmark untouched', async () => {
    vi.doMock('@lobechat/business-const/branding', () => ({ BRANDING_NAME: 'LobeHub' }));
    const handler = await loadHandler();

    expect(handler(SAMPLE_HTML)).toBe(SAMPLE_HTML);
  });

  it('replaces the wordmark with the custom brand name', async () => {
    vi.doMock('@lobechat/business-const/branding', () => ({ BRANDING_NAME: 'AI Workstation' }));
    const handler = await loadHandler();

    const result = handler(SAMPLE_HTML);
    expect(result).not.toContain('<svg');
    expect(result).not.toContain('LobeHub');
    expect(result).toContain('AI Workstation');
    expect(result).toContain('id="loading-brand"');
    // the rest of the document is preserved
    expect(result).toContain('<div id="root" style="height: 100%"></div>');
  });

  // The brand sits inside the boot-shell card in the real page; the rewrite
  // must replace only the wordmark and keep that structure.
  it('rewrites the real index.html without breaking the boot-shell markup', async () => {
    vi.doMock('@lobechat/business-const/branding', () => ({ BRANDING_NAME: 'AI Workstation' }));
    const handler = await loadHandler();
    const html = readFileSync(path.resolve(__dirname, '../../index.html'), 'utf8');

    const result = handler(html);
    expect(result).not.toContain('<svg');
    expect(result).toMatch(
      /<div id="loading-card">\s*<div id="loading-brand"[^>]*>AI Workstation<\/div>\s*<\/div>/,
    );
    expect(result).toContain('<div id="loading-nav"></div>');
  });

  it('escapes HTML-sensitive characters in the brand name', async () => {
    vi.doMock('@lobechat/business-const/branding', () => ({ BRANDING_NAME: 'A<B>&"C' }));
    const handler = await loadHandler();

    const result = handler(SAMPLE_HTML);
    expect(result).toContain('A&lt;B&gt;&amp;&quot;C');
    expect(result).not.toContain('A<B>');
  });
});
