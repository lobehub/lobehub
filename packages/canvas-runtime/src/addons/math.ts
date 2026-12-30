import katex from 'katex';
import css from 'katex/dist/katex.min.css?raw';

import { KATEX_FONTS } from './katexFonts';
import { katexStyleSheet } from './katexStyle';
import { registerCanvasAddon } from './registry';

const STYLE_ID = 'lobe-canvas-katex';

const injectStyle = () => {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = katexStyleSheet(css, KATEX_FONTS);
  document.head.append(style);
};

registerCanvasAddon('math', {
  render: (tex, block) => {
    injectStyle();
    return katex.renderToString(tex, { displayMode: block, output: 'html', throwOnError: false });
  },
});
