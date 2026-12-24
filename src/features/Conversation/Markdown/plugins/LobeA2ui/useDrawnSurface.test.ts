import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useDrawnSurface } from './useDrawnSurface';

const timeline = (status: string) =>
  JSON.stringify([{ component: 'Timeline', id: 'root', items: [{ status, title: 'Ship it' }] }]);

const draw = (source: string, writing = false) =>
  renderHook((props) => useDrawnSurface(props.source, 'inline_msg_0', props.writing), {
    initialProps: { source, writing },
  });

describe('useDrawnSurface', () => {
  it('draws a card the validator accepts', async () => {
    const { result } = draw(timeline('done'));

    await waitFor(() => expect(result.current.record).toMatchObject({ surfaceId: 'inline_msg_0' }));
    expect(result.current.fallbackSource).toBeUndefined();
  });

  it.each([
    ['a value outside the catalog', timeline('warning')],
    ['a body that is not JSON', 'not a card'],
  ])('falls back to the source of a settled card with %s', async (_, source) => {
    const { result } = draw(source);

    await waitFor(() => expect(result.current).toEqual({ fallbackSource: source }));
  });

  it('falls back only once a card that cannot be drawn has settled', async () => {
    const source = timeline('warning');
    const { rerender, result } = draw(source, true);

    await vi.dynamicImportSettled();
    expect(result.current.fallbackSource).toBeUndefined();

    rerender({ source, writing: false });
    await waitFor(() => expect(result.current.fallbackSource).toBe(source));
  });
});
