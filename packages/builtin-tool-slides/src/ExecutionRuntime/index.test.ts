import { describe, expect, it, vi } from 'vitest';

import { MAX_SLIDE_EDITS, MAX_SLIDE_ITEMS, MAX_SLIDES } from '../types';
import { SlidesExecutionRuntime } from './index';

describe('SlidesExecutionRuntime', () => {
  const service = { create: vi.fn(), edit: vi.fn(), list: vi.fn(), read: vi.fn() };
  const runtime = new SlidesExecutionRuntime(service);
  const slide = { layout: 'cards' as const, title: 'A' };

  it('refuses more than the server lays out at once, whatever the model sent', async () => {
    const results = [
      await runtime.createSlides({
        slides: Array.from({ length: MAX_SLIDES + 1 }, () => slide),
        title: 'A',
      }),
      await runtime.createSlides({
        slides: [{ ...slide, items: Array.from({ length: MAX_SLIDE_ITEMS + 1 }, () => ({})) }],
        title: 'A',
      }),
      await runtime.editSlides({
        edits: Array.from({ length: MAX_SLIDE_EDITS + 1 }, () => ({
          op: 'deleteSlide' as const,
          slide: 's1',
        })),
        fileId: 'file_1',
        summary: 'A',
      }),
    ];

    expect(results.map(({ error }) => error?.type)).toEqual(
      Array.from({ length: 3 }, () => 'invalid_input'),
    );
    expect(service.create).not.toHaveBeenCalled();
    expect(service.edit).not.toHaveBeenCalled();
  });
});
