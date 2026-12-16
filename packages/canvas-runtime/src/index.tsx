import '@lobehub/ui/theme.css';
import '@lobehub/ui/style.css';
import './base.css';

import { CANVAS_COMPONENTS } from '@lobechat/canvas';

import { defineCanvasElement } from './element';
import { type CanvasHostRoot, createHostRoot } from './host';
import { wrapCanvasTree } from './providers';
import { startThemeSync } from './theme';
import { chartViews } from './views/charts';
import { codeViews } from './views/code';
import { contentViews } from './views/content';
import { controlViews } from './views/controls';
import { dataViews } from './views/data';
import { layoutViews } from './views/layout';
import { mathViews } from './views/math';
import { mermaidViews } from './views/mermaid';
import { recordViews } from './views/records';
import { textViews } from './views/text';

const views = {
  ...layoutViews,
  ...textViews,
  ...contentViews,
  ...dataViews,
  ...recordViews,
  ...controlViews,
  ...chartViews,
  ...codeViews,
  ...mathViews,
  ...mermaidViews,
};

const reportError = (error: unknown, host: HTMLElement) => {
  console.error('[lobe-canvas]', error);
  window.dispatchEvent(
    new CustomEvent('lobe-canvas-component-error', {
      detail: {
        message: error instanceof Error ? error.message : String(error),
        tag: host.tagName.toLowerCase(),
      },
    }),
  );
};

if (typeof window !== 'undefined' && !customElements.get('lobe-flex')) {
  const stopThemeSync = startThemeSync();

  let hosts: CanvasHostRoot | undefined;
  let disposed = false;
  const getHosts = () => {
    hosts ??= createHostRoot({
      onError: reportError,
      wrap: wrapCanvasTree,
    });
    if (disposed) hosts.destroy();
    return hosts;
  };

  window.addEventListener(
    'lobe-canvas-dispose',
    () => {
      disposed = true;
      stopThemeSync();
      hosts?.destroy();
    },
    { once: true },
  );

  for (const spec of CANVAS_COMPONENTS) {
    customElements.define(
      spec.tag,
      defineCanvasElement(spec, views[spec.tag] ?? (() => null), getHosts),
    );
  }

  document.dispatchEvent(new CustomEvent('lobe-canvas:ready'));
}
