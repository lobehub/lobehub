import { CANVAS_COMPONENT_MAP } from '@lobechat/canvas';
import { act } from 'react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { defineCanvasElement } from '../element';
import { createHostRoot } from '../host';
import { recordViews } from './records';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  const hosts = createHostRoot({ onError: vi.fn(), wrap: (children) => children });
  customElements.define(
    'lobe-avatar',
    defineCanvasElement(
      CANVAS_COMPONENT_MAP.get('lobe-avatar')!,
      recordViews['lobe-avatar'],
      () => hosts,
    ),
  );
});

describe('lobe-avatar', () => {
  it('shows the image of a preview blob URL rather than reading it as a name', async () => {
    const main = document.createElement('main');
    main.innerHTML = '<lobe-avatar name="Ana Ruiz" src="blob:https://app.test/1"></lobe-avatar>';
    await act(async () => {
      document.body.append(main);
    });

    expect(main.querySelector('img')?.getAttribute('src')).toBe('blob:https://app.test/1');
  });
});
