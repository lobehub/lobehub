import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useUserStore } from '@/store/user';

import { useTurnContextCommand } from './useTurnContextCommand';

const state = vi.hoisted(() => ({ go: true }));

vi.mock('@/hooks/useTurnBinding', () => ({ useTurnBinding: () => state.go }));

const setLab = (showContextUsage?: boolean) =>
  useUserStore.setState((s) => ({ preference: { ...s.preference, lab: { showContextUsage } } }));

const setup = () =>
  renderHook(() => useTurnContextCommand({ agentId: 'agent-1', topicId: 'topic-1' }, 'key'));

const submit = (intercept: ReturnType<typeof useTurnContextCommand>['intercept']) => {
  const clearContent = vi.fn();
  let handled = false;
  act(() => {
    handled = intercept({ clearContent, getMarkdownContent: () => '/context' } as any);
  });
  return { clearContent, handled };
};

describe('useTurnContextCommand', () => {
  beforeEach(() => {
    state.go = true;
    setLab(true);
  });

  it('opens the panel in a Go engine topic when the Lab preference is on', () => {
    const { result } = setup();
    const { clearContent, handled } = submit(result.current.intercept);

    expect(handled).toBe(true);
    expect(clearContent).toHaveBeenCalledOnce();
    expect(result.current.open).toBeTypeOf('function');
    expect(result.current.visible).toBe(true);
  });

  it.each([undefined, false])('offers no panel when the Lab preference is %s', (lab) => {
    setLab(lab);
    const { result } = setup();

    expect(submit(result.current.intercept).handled).toBe(false);
    expect(result.current.open).toBeUndefined();
    expect(result.current.visible).toBe(false);
  });

  it('still needs the Go engine when the Lab preference is on', () => {
    state.go = false;
    const { result } = setup();

    expect(submit(result.current.intercept).handled).toBe(false);
    expect(result.current.open).toBeUndefined();
  });
});
