import { renderHook, waitFor } from '@testing-library/react';
import { beforeAll, describe, expect, it, vi } from 'vitest';

import { useDrawnSurface } from './useDrawnSurface';

const listedTwice = JSON.stringify([
  { children: ['intro', 'section', 'list'], component: 'Column', id: 'root' },
  { component: 'Text', id: 'intro', text: 'Round 130' },
  { children: ['list'], component: 'Section', id: 'section', title: 'Ready to merge' },
  { children: ['item'], component: 'Column', id: 'list' },
  { component: 'Text', id: 'item', text: 'Round credits once' },
]);

const unknownStatus = JSON.stringify([
  { children: ['title', 'plan'], component: 'Column', id: 'root' },
  { component: 'Heading', id: 'title', text: 'Release plan' },
  { component: 'Timeline', id: 'plan', items: [{ status: 'warning', title: 'Ship it' }] },
]);

const draw = (source: string, writing = false) =>
  renderHook((props) => useDrawnSurface(props.source, 'inline_msg_0', props.writing), {
    initialProps: { source, writing },
  });

describe('useDrawnSurface', () => {
  // The hook loads the validator on demand; a cold load can outlast the wait for a result.
  beforeAll(async () => {
    await import('@lobehub/a2ui/validate');
  });

  it('draws a card that is right, as it is', async () => {
    const { result } = draw('[{"id":"root","component":"Text","text":"All good"}]');

    await waitFor(() => expect(result.current).toMatchObject({ ok: true }));
    expect(result.current).not.toHaveProperty('repaired');
  });

  it('draws a card that lists a part under two parents, and marks it as repaired', async () => {
    const { result } = draw(listedTwice);

    await waitFor(() => expect(result.current).toMatchObject({ ok: true, repaired: true }));
    const operations = JSON.stringify(result.current);
    expect(operations).toContain('"children":["intro","section"]');
    expect(operations).toContain('"children":["list"]');
  });

  it('keeps the words of a card with a value outside the catalog', async () => {
    const { result } = draw(unknownStatus);

    await waitFor(() =>
      expect(result.current).toEqual({
        ok: false,
        words: { text: expect.stringContaining('Ship it'), title: 'Release plan' },
      }),
    );
  });

  it('has no words for a block it cannot read', async () => {
    const { result } = draw('not json');

    await waitFor(() => expect(result.current).toEqual({ ok: false, words: {} }));
  });

  it.each([
    ['listed twice', listedTwice, { ok: true, repaired: true }],
    ['impossible to draw', unknownStatus, { ok: false }],
  ])('judges a card %s only once it is written', async (_, source, settled) => {
    const { rerender, result } = draw(source, true);
    await vi.dynamicImportSettled();
    expect(result.current?.ok).not.toBe(false);
    expect(result.current ?? {}).not.toHaveProperty('repaired');

    rerender({ source, writing: false });
    await waitFor(() => expect(result.current).toMatchObject(settled));

    rerender({ source, writing: true });
    expect(result.current?.ok).not.toBe(false);
    expect(result.current ?? {}).not.toHaveProperty('repaired');
  });
});
