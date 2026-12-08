import { describe, expect, it } from 'vitest';

import { katexStyleSheet } from './katexStyle';

const css =
  '@font-face{font-family:KaTeX_Main;src:url(fonts/KaTeX_Main-Regular.woff2) format("woff2"),url(fonts/KaTeX_Main-Regular.woff) format("woff"),url(fonts/KaTeX_Main-Regular.ttf) format("truetype")}' +
  '@font-face{font-family:KaTeX_AMS;src:url(fonts/KaTeX_AMS-Regular.woff2) format("woff2"),url(fonts/KaTeX_AMS-Regular.woff) format("woff"),url(fonts/KaTeX_AMS-Regular.ttf) format("truetype")}' +
  '.katex{font:normal 1.21em KaTeX_Main}';

describe('katexStyleSheet', () => {
  it('inlines each woff2 font and drops the woff and ttf fallbacks', () => {
    const sheet = katexStyleSheet(css, {
      'KaTeX_AMS-Regular': 'data:font/woff2;base64,AMS',
      'KaTeX_Main-Regular': 'data:font/woff2;base64,MAIN',
    });

    expect(sheet).toContain('src:url(data:font/woff2;base64,MAIN) format("woff2")}');
    expect(sheet).toContain('src:url(data:font/woff2;base64,AMS) format("woff2")}');
    expect(sheet).not.toMatch(/\.woff\)|\.ttf\)|url\(fonts\//);
    expect(sheet).toContain('.katex{font:normal 1.21em KaTeX_Main}');
  });

  it('drops a face whose font is missing rather than leave a network URL', () => {
    const sheet = katexStyleSheet(css, { 'KaTeX_Main-Regular': 'data:font/woff2;base64,MAIN' });

    expect(sheet).not.toContain('url(fonts/');
    expect(sheet).not.toContain('KaTeX_AMS');
  });
});
