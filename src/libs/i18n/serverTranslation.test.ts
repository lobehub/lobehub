// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

import zhAuth from '../../../locales/zh-CN/auth.json';
import zhMetadata from '../../../locales/zh-CN/metadata.json';
import { getLocale, translation } from './serverTranslation';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('getLocale', () => {
  it('normalizes the requested locale', async () => {
    expect(await getLocale('zh-CN')).toBe('zh-CN');
  });

  it('returns the default locale without one', async () => {
    expect(await getLocale()).toBe('en-US');
  });
});

describe('translation', () => {
  it('reads the English default namespace', async () => {
    const { locale, t } = await translation('metadata', 'en-US');

    expect(locale).toBe('en-US');
    expect(t('chat.title', { appName: 'LobeHub' })).toBe(
      'LobeHub · Agent teammates that grow with you',
    );
  });

  it('reads the requested locale', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const metadata = await translation('metadata', 'zh-CN');
    const auth = await translation('auth', 'zh-CN');

    expect(metadata.t('chat.title', { appName: 'LobeHub' })).toBe(
      zhMetadata['chat.title'].replace('{{appName}}', 'LobeHub'),
    );
    expect(auth.t('betterAuth.signin.emailStep.title')).toBe(
      zhAuth['betterAuth.signin.emailStep.title'],
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it('serves English for an unsupported locale', async () => {
    const { t } = await translation('metadata', 'zz-ZZ');

    expect(t('chat.title', { appName: 'LobeHub' })).toBe(
      'LobeHub · Agent teammates that grow with you',
    );
  });

  it('returns the key when no file has it', async () => {
    const { t } = await translation('metadata', 'en-US');

    expect(t('missing.key')).toBe('missing.key');
  });
});
