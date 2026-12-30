import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useSkillCaptureSuggestion } from './useSkillCaptureSuggestion';

const mocks = vi.hoisted(() => ({ getSkillCaptureSuggestion: vi.fn() }));

vi.mock('@/services/agentSignal', () => ({
  agentSignalService: { getSkillCaptureSuggestion: mocks.getSkillCaptureSuggestion },
}));

const offer = { eligible: true, tools: ['excel/read', 'excel/write'], topicCount: 3 };

describe('useSkillCaptureSuggestion', () => {
  beforeEach(() => {
    mocks.getSkillCaptureSuggestion.mockReset().mockResolvedValue(offer);
  });

  /**
   * Mid-reply the entry must neither fetch nor show: a mounted footer row re-measures on every
   * streamed chunk, and the offer belongs to a finished turn.
   */
  it('offers nothing while a reply generates, and re-checks once it finishes', async () => {
    const { rerender, result } = renderHook(
      ({ enabled }) => useSkillCaptureSuggestion({ agentId: 'a1', enabled, topicId: 't-gen' }),
      { initialProps: { enabled: false } },
    );
    expect(mocks.getSkillCaptureSuggestion).not.toHaveBeenCalled();
    expect(result.current.suggestion).toBeUndefined();

    rerender({ enabled: true });
    await waitFor(() => expect(result.current.suggestion).toEqual(offer));

    rerender({ enabled: false });
    expect(result.current.suggestion).toBeUndefined();

    rerender({ enabled: true });
    await waitFor(() => expect(mocks.getSkillCaptureSuggestion).toHaveBeenCalledTimes(2));
  });

  it.each([
    ['ineligible', { ...offer, eligible: false }],
    [
      'dismissed',
      { ...offer, eligible: false, state: { at: '', status: 'dismissed', toolKeys: [] } },
    ],
  ])('returns no suggestion for a %s workflow, so no bar is mounted', async (name, response) => {
    mocks.getSkillCaptureSuggestion.mockResolvedValue(response);
    const { result } = renderHook(() =>
      useSkillCaptureSuggestion({ agentId: 'a1', enabled: true, topicId: `t-${name}` }),
    );

    await waitFor(() => expect(mocks.getSkillCaptureSuggestion).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.suggestion).toBeUndefined();
  });
});
