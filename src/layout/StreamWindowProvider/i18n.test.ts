import { describe, expect, it } from 'vitest';

import zhDevice from '@/../locales/zh-CN/device.json';
import defaultDevice from '@/locales/default/device';

import { createStreamI18n } from './i18n';

const KEY = 'streaming.ended.close';

describe('createStreamI18n', () => {
  it('serves English from the bundled source', async () => {
    const i18n = await createStreamI18n('en-US');

    expect(i18n.language).toBe('en-US');
    expect(i18n.t(KEY, { ns: 'device' })).toBe(defaultDevice[KEY]);
  });

  it('loads the device namespace of the window language before resolving', async () => {
    const i18n = await createStreamI18n('zh-CN');

    expect(i18n.language).toBe('zh-CN');
    expect(i18n.t(KEY, { ns: 'device' })).toBe((zhDevice as Record<string, string>)[KEY]);
  });

  it('falls back to English for a language the app does not ship', async () => {
    const i18n = await createStreamI18n('xx-YY');

    expect(i18n.t(KEY, { ns: 'device' })).toBe(defaultDevice[KEY]);
  });

  it('keeps instances apart', async () => {
    const zh = await createStreamI18n('zh-CN');
    const en = await createStreamI18n('en-US');

    expect(zh.language).toBe('zh-CN');
    expect(en.language).toBe('en-US');
  });
});
