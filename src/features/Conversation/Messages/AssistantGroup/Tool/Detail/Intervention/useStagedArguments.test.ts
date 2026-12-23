/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { useChatStore } from '@/store/chat';

import { useStagedArguments } from './useStagedArguments';

describe('useStagedArguments', () => {
  beforeEach(() => useChatStore.setState({ stagedToolArguments: {} }));

  it('gives the edit back to the card a failed approval mounts again', () => {
    const mountCard = (id: string) => renderHook(() => useStagedArguments(id));

    const card = mountCard('tool-a');
    act(() => card.result.current.stageArguments({ path: 'edited' }));
    // The approval reads right after the editor flushed, before a render.
    expect(card.result.current.getStagedArguments()).toEqual({ path: 'edited' });
    card.unmount();

    const again = mountCard('tool-a');
    expect(again.result.current.stagedArguments).toEqual({ path: 'edited' });
    expect(mountCard('tool-b').result.current.stagedArguments).toBeUndefined();

    act(() => again.result.current.stageArguments(undefined));
    expect(useChatStore.getState().stagedToolArguments).toEqual({});
  });
});
