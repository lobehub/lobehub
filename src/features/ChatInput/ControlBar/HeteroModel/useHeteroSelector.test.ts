import type { HeterogeneousProviderConfig, HeteroSelection } from '@lobechat/types';
import { getHeteroSelectorCapability } from '@lobechat/types';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useHeteroSelector } from './useHeteroSelector';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('./useTargetModelCatalog', () => ({
  useTargetModelCatalog: () => ({ data: undefined, isLoading: false }),
}));

const capability = getHeteroSelectorCapability('codex')!;

const setup = () => {
  const saves: { resolve: () => void; selection: HeteroSelection }[] = [];
  const patch = vi.fn((selection: HeteroSelection) => {
    const { promise, resolve } = Promise.withResolvers<void>();
    saves.push({ resolve, selection });
    return promise;
  });
  const hook = renderHook(
    ({ provider }: { provider: HeterogeneousProviderConfig }) =>
      useHeteroSelector({ capability, open: true, patch, provider }),
    { initialProps: { provider: { args: ['--model', 'gpt-a'], type: 'codex' } } },
  );
  const settle = async (index: number) => {
    await act(async () => saves[index].resolve());
  };
  return { hook, patch, saves, settle };
};

describe('useHeteroSelector saves', () => {
  it('keeps a pick made while an earlier save is still landing', async () => {
    const { hook, saves, settle } = setup();

    act(() => hook.result.current.select('model', 'gpt-b'));
    act(() => hook.result.current.select('speed', 'fast'));
    expect(hook.result.current.view.model).toBe('gpt-b');
    expect(hook.result.current.view.speed).toBe('fast');

    // The store still holds the old model (its refetch after the first save, say).
    hook.rerender({ provider: { args: ['--model', 'gpt-a'], type: 'codex' } });
    expect(hook.result.current.view.model).toBe('gpt-b');

    // One save at a time; the second waits and carries the whole burst.
    expect(saves).toHaveLength(1);
    await settle(0);
    expect(saves).toHaveLength(2);
    expect(saves[1].selection).toMatchObject({ model: 'gpt-b', speed: 'fast' });
    expect(hook.result.current.view.model).toBe('gpt-b');
  });

  it('shows the store again once every save has landed', async () => {
    const { hook, settle } = setup();

    act(() => hook.result.current.select('model', 'gpt-b'));
    hook.rerender({ provider: { model: 'gpt-b', type: 'codex' } });
    await settle(0);

    // A later change from elsewhere shows through.
    hook.rerender({ provider: { model: 'gpt-c', type: 'codex' } });
    expect(hook.result.current.view.model).toBe('gpt-c');
  });
});
