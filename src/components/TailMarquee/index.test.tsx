import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import TailMarquee from './index';

// jsdom has no layout: give the text a width wider than its container.
const overflowBy = (overflow: number) => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(100 + overflow);
};

describe('TailMarquee', () => {
  afterEach(() => vi.restoreAllMocks());

  it('scrolls head-anchored text left, by the hidden width', () => {
    overflowBy(60);
    const { container } = render(<TailMarquee anchor={'head'}>host</TailMarquee>);
    const root = container.firstElementChild as HTMLElement;

    expect(root.style.getPropertyValue('--tail-marquee-offset')).toBe('-60px');
  });

  it('keeps scrolling tail-anchored text right by default', () => {
    overflowBy(60);
    const { container } = render(<TailMarquee>~/a/long/path</TailMarquee>);
    const root = container.firstElementChild as HTMLElement;

    expect(root.style.getPropertyValue('--tail-marquee-offset')).toBe('60px');
  });

  it('lays a blur edge on both ends only when the text overflows', () => {
    overflowBy(60);
    const { container, unmount } = render(
      <TailMarquee anchor={'head'} edge={'blur'}>
        host
      </TailMarquee>,
    );
    expect(
      [...container.querySelectorAll('[data-edge]')].map((el) => el.getAttribute('data-edge')),
    ).toEqual(['left', 'right']);
    unmount();

    overflowBy(0);
    const fits = render(<TailMarquee edge={'blur'}>host</TailMarquee>);
    expect(fits.container.querySelectorAll('[data-edge]')).toHaveLength(0);
  });

  it('adds no blur edges in the default mask mode', () => {
    overflowBy(60);
    const { container } = render(<TailMarquee>host</TailMarquee>);

    expect(container.querySelectorAll('[data-edge]')).toHaveLength(0);
  });
});
