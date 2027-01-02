/**
 * @vitest-environment happy-dom
 */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { usePortalSkillState } from './usePortalSkillState';

const locate = vi.hoisted(() => vi.fn());
const mutate = vi.fn();

vi.mock('@/features/AgentOwnedSkillModal/useLocateSkill', () => ({
  useLocateSkill: locate,
}));

beforeEach(() => {
  vi.clearAllMocks();
  locate.mockReturnValue({ mutate });
});

describe('usePortalSkillState', () => {
  it('finds the owner of a skill the link names only by id', () => {
    locate.mockReturnValue({
      data: { agentId: 'agt_1', id: 'skl_1', name: 'daily-tick' },
      mutate,
    });
    const { result } = renderHook(() => usePortalSkillState('skl_1'));

    expect(locate).toHaveBeenCalledWith('skl_1');
    expect(result.current).toMatchObject({ agentId: 'agt_1', name: 'daily-tick' });
    expect(result.current.failure).toBeUndefined();
    expect(result.current.inLibrary).toBe(false);
  });

  it('knows a library skill, which no agent owns, from one still being looked up', () => {
    expect(renderHook(() => usePortalSkillState('skl_1')).result.current.inLibrary).toBe(false);

    locate.mockReturnValue({
      data: { id: 'skl_1', name: 'weekly', title: 'Weekly report' },
      mutate,
    });
    const { result } = renderHook(() => usePortalSkillState('skl_1'));

    expect(result.current).toMatchObject({
      inLibrary: true,
      name: 'weekly',
      title: 'Weekly report',
    });
    expect(result.current.agentId).toBeUndefined();
    expect(result.current.failure).toBeUndefined();
  });

  it('skips the lookup when the link already named the owner', () => {
    const { result } = renderHook(() => usePortalSkillState('skl_1', 'agt_2'));

    expect(locate).toHaveBeenCalledWith(null);
    expect(result.current.agentId).toBe('agt_2');
  });

  it('tells a deleted skill apart from a lookup that failed and can be retried', () => {
    locate.mockReturnValue({ error: { data: { code: 'NOT_FOUND' } }, mutate });
    expect(renderHook(() => usePortalSkillState('skl_1')).result.current.failure).toBe('notFound');

    locate.mockReturnValue({ error: new Error('offline'), mutate });
    const { result } = renderHook(() => usePortalSkillState('skl_1'));
    expect(result.current.failure).toBe('loadFailed');

    act(() => result.current.retry());
    expect(mutate).toHaveBeenCalledTimes(1);
  });
});
