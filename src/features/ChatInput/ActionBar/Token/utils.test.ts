import { describe, expect, it } from 'vitest';

import { getToolContextRefreshKey, isContextWindowTagVisible } from './utils';

describe('Token tool utils', () => {
  describe('getToolContextRefreshKey', () => {
    it('changes when web search switches between off and application search', () => {
      const baseKey = getToolContextRefreshKey({
        agentId: 'agent-1',
        searchMode: 'off',
        useModelBuiltinSearch: false,
      });

      expect(
        getToolContextRefreshKey({
          agentId: 'agent-1',
          searchMode: 'auto',
          useModelBuiltinSearch: false,
        }),
      ).not.toBe(baseKey);
    });

    it('changes when web search switches between application and model builtin search', () => {
      const appSearchKey = getToolContextRefreshKey({
        agentId: 'agent-1',
        searchMode: 'auto',
        useModelBuiltinSearch: false,
      });

      expect(
        getToolContextRefreshKey({
          agentId: 'agent-1',
          searchMode: 'auto',
          useModelBuiltinSearch: true,
        }),
      ).not.toBe(appSearchKey);
    });

    it('changes when switching between chat and agent modes', () => {
      const chatModeKey = getToolContextRefreshKey({
        agentId: 'agent-1',
        enableAgentMode: false,
      });

      expect(
        getToolContextRefreshKey({
          agentId: 'agent-1',
          enableAgentMode: true,
        }),
      ).not.toBe(chatModeKey);
    });
  });

  describe('isContextWindowTagVisible', () => {
    it('stays hidden at exactly 50% usage by default', () => {
      expect(
        isContextWindowTagVisible({ alwaysShow: false, maxTokens: 1000, totalToken: 500 }),
      ).toBe(false);
    });

    it('shows past 50% usage by default', () => {
      expect(
        isContextWindowTagVisible({ alwaysShow: false, maxTokens: 1000, totalToken: 501 }),
      ).toBe(true);
    });

    it('shows at exactly 50% usage when the user always shows it', () => {
      expect(
        isContextWindowTagVisible({ alwaysShow: true, maxTokens: 1000, totalToken: 500 }),
      ).toBe(true);
    });

    it('shows an empty conversation when the user always shows it', () => {
      expect(isContextWindowTagVisible({ alwaysShow: true, maxTokens: 1000, totalToken: 0 })).toBe(
        true,
      );
    });
  });
});
