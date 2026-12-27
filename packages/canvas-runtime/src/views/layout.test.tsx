import { CANVAS_COMPONENT_MAP } from '@lobechat/canvas';
import { act } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { defineCanvasElement } from '../element';
import { createHostRoot } from '../host';
import { layoutViews } from './layout';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  const hosts = createHostRoot({ onError: vi.fn(), wrap: (children) => children });
  for (const tag of ['lobe-card', 'lobe-grid'])
    customElements.define(
      tag,
      defineCanvasElement(CANVAS_COMPONENT_MAP.get(tag)!, layoutViews[tag], () => hosts),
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

describe('layout views', () => {
  it('draws a card with its title above the slotted content', async () => {
    const main = await mount(
      '<lobe-card title="By model" variant="filled"><p id="body">x</p></lobe-card>',
    );
    const card = main.querySelector('[data-lobe-canvas-card]')!;

    expect(card.getAttribute('data-lobe-canvas-card')).toBe('filled');
    expect(card.querySelector('[data-lobe-canvas-card-title]')?.textContent).toBe('By model');
    expect(card.querySelector('[data-lobe-canvas-card-body] #body')).not.toBeNull();
  });

  it('marks the grid with its column count', async () => {
    const main = await mount('<lobe-grid rows="3"><div>a</div></lobe-grid>');

    expect(
      main.querySelector('[data-lobe-canvas-grid]')?.getAttribute('data-lobe-canvas-grid'),
    ).toBe('3');
  });
});
