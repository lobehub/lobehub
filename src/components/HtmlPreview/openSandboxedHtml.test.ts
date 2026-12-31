import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openSandboxedHtmlInBrowser } from './openSandboxedHtml';

describe('openSandboxedHtmlInBrowser', () => {
  const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:mock-url');
  const revokeObjectURL = vi.fn();
  const openSpy = vi.fn();
  let capturedBlobs: Blob[] = [];

  beforeEach(() => {
    vi.useFakeTimers();
    capturedBlobs = [];
    createObjectURL.mockImplementation((blob: Blob) => {
      capturedBlobs.push(blob);
      return 'blob:mock-url';
    });
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL,
      revokeObjectURL,
    });
    vi.stubGlobal('window', {
      ...window,
      open: openSpy,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('escapes HTML breakout payloads in the document title and attributes in srcdoc', async () => {
    openSandboxedHtmlInBrowser({
      html: '<p data-x="1&2">hi</p>',
      title: '/workspace/</title><script>alert(1)</script>.html',
    });

    expect(capturedBlobs).toHaveLength(1);
    const shell = await capturedBlobs[0].text();

    // Only the filename segment after the last slash is placed inside <title>, escaped.
    expect(shell).toContain('<title>script&gt;.html</title>');
    expect(shell).not.toContain('</title><script>');
    expect(shell).toContain(
      '<iframe sandbox="allow-scripts allow-modals allow-popups" srcdoc="<p data-x=&quot;1&amp;2&quot;>hi</p>"></iframe>',
    );
    expect(shell).not.toContain('allow-same-origin');
    expect(openSpy).toHaveBeenCalledWith('blob:mock-url', '_blank', 'noopener,noreferrer');
  });

  it('injects baseUrl when provided and defers revokeObjectURL by 60s', async () => {
    openSandboxedHtmlInBrowser({
      baseUrl: 'https://cdn.example.com/site/',
      html: '<html><head></head><body>ok</body></html>',
      title: 'index.html',
    });

    const shell = await capturedBlobs[0].text();
    expect(shell).toContain('https://cdn.example.com/site/');
    expect(revokeObjectURL).not.toHaveBeenCalled();

    vi.advanceTimersByTime(59_999);
    expect(revokeObjectURL).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-url');
  });
});
