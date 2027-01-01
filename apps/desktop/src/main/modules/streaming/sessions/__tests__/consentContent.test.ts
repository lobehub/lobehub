import { describe, expect, it } from 'vitest';

import { consentContent } from '../consentContent';

const strings = (titles: string) => (key: string) =>
  key.endsWith('NoteTitle') ? titles : key.endsWith('Note') ? 'Body.' : key;

describe('consentContent', () => {
  const changed = {
    code: '123456',
    kind: 'changed' as const,
    offerAlways: true,
    unverified: false,
    viewerName: 'Studio',
  };
  const options = { expiresAt: 1, platform: 'mac' as const };

  it('leaves a space between a note title and its body after a Latin full stop, none after a CJK one', () => {
    expect(
      consentContent(strings('This device uses a new key.'), changed, options).note?.title,
    ).toBe('This device uses a new key. ');
    expect(consentContent(strings('这台设备换了一把密钥。'), changed, options).note?.title).toBe(
      '这台设备换了一把密钥。',
    );
  });

  it('shows the digits in two groups and offers always-allow first, deny last', () => {
    const content = consentContent(strings('t'), changed, options);
    expect(content.code).toBe('123 456');
    expect(content.actions.map((action) => action.choice)).toEqual(['always', 'allow', 'deny']);
  });
});
