import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useChatStore } from '@/store/chat';
import { chatPortalSelectors } from '@/store/chat/selectors';

import { PortalViewType } from './initialState';

describe('portal openSkillDetail', () => {
  it('opens the skill, with its owner only when the link names it', () => {
    const { result } = renderHook(() => useChatStore());

    act(() => {
      result.current.openSkillDetail('skl_1');
    });
    expect(result.current.showPortal).toBe(true);
    expect(chatPortalSelectors.skillDetailView(result.current)).toEqual({
      skillId: 'skl_1',
      type: PortalViewType.SkillDetail,
    });

    act(() => {
      result.current.openSkillDetail('skl_2', 'agt_1');
    });
    expect(chatPortalSelectors.skillDetailView(result.current)).toEqual({
      agentId: 'agt_1',
      skillId: 'skl_2',
      type: PortalViewType.SkillDetail,
    });
  });
});
