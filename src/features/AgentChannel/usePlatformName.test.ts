import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import zhCN from '../../../locales/zh-CN/agent.json';
import { usePlatformName } from './usePlatformName';

// A translator over the real zh-CN file: a key the locale has wins, otherwise the default value.
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) =>
      (zhCN as Record<string, string>)[key] ?? options?.defaultValue ?? key,
  }),
}));

describe('usePlatformName', () => {
  it('uses the locale name for platforms the locale calls differently', () => {
    const { result } = renderHook(() => usePlatformName());

    expect(result.current({ id: 'dingtalk', name: 'DingTalk' })).toBe('钉钉');
    expect(result.current({ id: 'wecom', name: 'WeCom' })).toBe('企业微信');
    expect(result.current({ id: 'feishu', name: 'Feishu' })).toBe('飞书');
  });

  it('keeps the platform name where the locale has none', () => {
    const { result } = renderHook(() => usePlatformName());

    expect(result.current({ id: 'discord', name: 'Discord' })).toBe('Discord');
  });
});
