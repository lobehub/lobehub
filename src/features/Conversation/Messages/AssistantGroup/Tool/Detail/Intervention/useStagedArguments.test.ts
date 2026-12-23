/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { createStore, Provider } from '../../../../../store';
import { useStagedArguments } from './useStagedArguments';

describe('useStagedArguments', () => {
  it('gives the edit back to the card a failed approval mounts again', () => {
    const store = createStore({ context: { agentId: 'agent', threadId: null, topicId: 'topic' } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(Provider, { children, createStore: () => store });
    const mountCard = (id: string) => renderHook(() => useStagedArguments(id), { wrapper });

    const card = mountCard('tool-a');
    act(() => card.result.current.stageArguments({ path: 'edited' }));
    // The approval reads right after the editor flushed, before a render.
    expect(card.result.current.getStagedArguments()).toEqual({ path: 'edited' });
    card.unmount();

    expect(mountCard('tool-a').result.current.stagedArguments).toEqual({ path: 'edited' });
    expect(mountCard('tool-b').result.current.stagedArguments).toBeUndefined();
  });
});
