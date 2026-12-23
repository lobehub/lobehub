import { describe, expect, it } from 'vitest';

import type { CanvasChildItem } from '../props';
import { galleryImages, listItems, statGroupItems, stepItems, timelineItems } from './recordItems';

const child = (tag: string, attrs: Record<string, string>, label = ''): CanvasChildItem => ({
  attrs,
  label,
  nodes: [],
  tag,
});

describe('timelineItems', () => {
  it('maps statuses onto step states', () => {
    const items = timelineItems([
      { status: 'done', title: 'a' },
      { status: 'current', title: 'b' },
      { status: 'upcoming', title: 'c' },
      { status: 'late', title: 'd' },
      { title: 'e' },
    ]);
    expect(items.map((item) => item.status)).toEqual(['finish', 'process', 'wait', 'wait', 'wait']);
  });
});

describe('galleryImages', () => {
  it('reads lobe-image children in order and skips images without a source', () => {
    expect(
      galleryImages([
        child('lobe-image', { caption: 'Before', src: 'blob:a' }),
        child('lobe-image', { caption: 'No source' }),
        child('lobe-image', { src: 'blob:b' }),
      ]),
    ).toEqual([
      { caption: 'Before', url: 'blob:a' },
      { caption: undefined, url: 'blob:b' },
    ]);
  });
});

describe('listItems', () => {
  it('labels an item by its label attribute, else by its text', () => {
    const items = listItems([
      child('lobe-list-item', { label: 'Collect' }, 'detail'),
      child('lobe-list-item', {}, 'Plain'),
    ]);
    expect(items.map((item) => item.label)).toEqual(['Collect', 'Plain']);
  });

  it('keeps the value a display fact, since an A2UI list hides the value of a clickable row', () => {
    const [item] = listItems([
      child('lobe-list-item', { label: 'Design review', value: 'Mon 10:00' }),
    ]);
    expect(item.value).toBe('Mon 10:00');
    expect('onClick' in item).toBe(false);
  });

  it('keeps a disabled item disabled unless the attribute says false', () => {
    const items = listItems([
      child('lobe-list-item', { disabled: '' }),
      child('lobe-list-item', { disabled: 'false' }),
    ]);
    expect(items.map((item) => item.disabled)).toEqual([true, false]);
  });
});

describe('statGroupItems', () => {
  it('shows a delta with no trend and no sign as a caption, not as a rise', () => {
    const [share, signed, trended] = statGroupItems([
      { delta: '21.9%', label: 'Free', value: '112 GB' },
      { delta: '-0.4s', label: 'Latency', value: '2.1s' },
      { delta: '+23%', label: 'Cost', trend: 'up', value: '$18,420' },
    ]);
    expect(share).toEqual({
      delta: undefined,
      direction: undefined,
      hint: '21.9%',
      label: 'Free',
      value: '112 GB',
    });
    expect(signed).toMatchObject({ delta: '-0.4s', hint: undefined });
    expect(trended).toMatchObject({ delta: '+23%', direction: 'up', hint: undefined });
  });
});

describe('stepItems', () => {
  it('leaves a step without a status waiting, since A2UI Steps would mark it finished', () => {
    expect(
      stepItems([{ title: 'Collect usage' }, { status: 'finish', title: 'Compare plans' }]).map(
        (item) => item.status,
      ),
    ).toEqual(['wait', 'finish']);
  });
});
