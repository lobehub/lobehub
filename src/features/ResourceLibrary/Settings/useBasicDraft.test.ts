/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { KnowledgeBaseItem } from '@/types/knowledgeBase';

import { useBasicDraft } from './useBasicDraft';

const actions = vi.hoisted(() => ({
  updateKnowledgeBase: vi.fn(),
  updateKnowledgeBaseCover: vi.fn(),
}));

vi.mock('@/store/library', () => ({
  useKnowledgeBaseStore: (selector: (s: typeof actions) => unknown) => selector(actions),
}));

const library = (patch: Partial<KnowledgeBaseItem> = {}) =>
  ({ description: 'old text', id: 'kb', name: 'Old', settings: {}, ...patch }) as KnowledgeBaseItem;

const setup = () =>
  renderHook((item: KnowledgeBaseItem) => useBasicDraft(item), {
    initialProps: library(),
  });

describe('useBasicDraft', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('follows a refresh in untouched fields and does not write them back', async () => {
    const { rerender, result } = setup();
    rerender(library({ description: 'new text', name: 'New' }));

    expect(result.current).toMatchObject({ changed: false, description: 'new text', name: 'New' });

    act(() => result.current.setCover('preset:new'));
    await act(() => result.current.save());

    expect(actions.updateKnowledgeBaseCover).toHaveBeenCalledWith('kb', 'preset:new');
    expect(actions.updateKnowledgeBase).not.toHaveBeenCalled();
  });

  it('keeps an edited field across a refresh and submits only that field', async () => {
    const { rerender, result } = setup();
    act(() => result.current.setName(' Mine '));
    rerender(library({ description: 'new text', name: 'New' }));
    expect(result.current.name).toBe(' Mine ');

    await act(() => result.current.save());

    expect(actions.updateKnowledgeBase).toHaveBeenCalledWith('kb', { name: 'Mine' });
    expect(actions.updateKnowledgeBaseCover).not.toHaveBeenCalled();
  });

  it('can clear the description and the cover', async () => {
    const { rerender, result } = setup();
    rerender(library({ settings: { cover: 'preset:old' } }));
    act(() => {
      result.current.setDescription('');
      result.current.setCover(null);
    });
    await act(() => result.current.save());

    expect(actions.updateKnowledgeBase).toHaveBeenCalledWith('kb', { description: '' });
    expect(actions.updateKnowledgeBaseCover).toHaveBeenCalledWith('kb', null);
  });

  it('keeps what was typed while saving', async () => {
    let finish = () => {};
    actions.updateKnowledgeBase.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const { result } = setup();
    act(() => result.current.setName('Mine'));
    let saving!: Promise<void>;
    act(() => {
      saving = result.current.save();
    });
    act(() => result.current.setName('Mine 2'));
    await act(async () => {
      finish();
      await saving;
    });

    expect(result.current.name).toBe('Mine 2');
  });

  it('keeps the edits when saving fails', async () => {
    actions.updateKnowledgeBase.mockRejectedValueOnce(new Error('offline'));
    const { result } = setup();
    act(() => result.current.setName('Mine'));
    await act(async () => {
      await expect(result.current.save()).rejects.toThrow('offline');
    });

    expect(result.current).toMatchObject({ changed: true, name: 'Mine' });
  });
});
