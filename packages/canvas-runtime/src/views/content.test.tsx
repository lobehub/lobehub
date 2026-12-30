import { CANVAS_COMPONENT_MAP } from '@lobechat/canvas';
import { act } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { defineCanvasElement } from '../element';
import { createHostRoot } from '../host';
import { wrapCanvasTree } from '../providers';
import { contentViews } from './content';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  const hosts = createHostRoot({ onError: vi.fn(), wrap: wrapCanvasTree });
  for (const tag of Object.keys(contentViews))
    customElements.define(
      tag,
      defineCanvasElement(CANVAS_COMPONENT_MAP.get(tag)!, contentViews[tag], () => hosts),
    );
});

const mount = async (html: string) => {
  const main = document.createElement('main');
  main.innerHTML = html;
  await act(async () => {
    document.body.append(main);
  });
  return main;
};

describe('content views', () => {
  it.each(['lobe-empty', 'lobe-callout'])(
    '%s fires lobe-change "action" from its button',
    async (tag) => {
      const main = await mount(`<${tag} title="Nothing yet" action-label="Refresh"></${tag}>`);
      const values: unknown[] = [];
      main.addEventListener('lobe-change', (event) =>
        values.push((event as CustomEvent).detail.value),
      );

      const button = [...main.querySelectorAll('button')].find(
        (node) => node.textContent === 'Refresh',
      );
      await act(async () => {
        button!.click();
      });

      expect(values).toEqual(['action']);
    },
  );

  it('quotes its text with the attribution', async () => {
    const main = await mount(
      '<lobe-quote author="Ana" role="CFO">Costs are predictable.</lobe-quote>',
    );

    expect(main.querySelector('blockquote')?.textContent).toBe('Costs are predictable.');
    expect(main.querySelector('figcaption')?.textContent).toBe('Ana, CFO');
  });

  it('draws one key cap per key', async () => {
    const main = await mount(`<lobe-kbd keys='["Cmd","K"]' label="Search"></lobe-kbd>`);

    expect([...main.querySelectorAll('kbd')].map((node) => node.textContent)).toEqual(['Cmd', 'K']);
  });

  it('shows the link host when no domain is given and drops unsafe links', async () => {
    const main = await mount(
      '<lobe-link-card href="https://www.lobehub.com/docs" title="Docs"></lobe-link-card><lobe-link-card href="javascript:alert(1)" title="Bad"></lobe-link-card>',
    );
    const links = main.querySelectorAll('a[data-lobe-canvas-link-card]');

    expect(links).toHaveLength(1);
    expect(links[0].textContent).toContain('lobehub.com');
  });
});
