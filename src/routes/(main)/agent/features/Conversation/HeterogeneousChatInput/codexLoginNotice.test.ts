import { describe, expect, it } from 'vitest';

import { resolveCodexLoginNotice } from './codexLoginNotice';

const account = {
  email: 'a@b.c',
  expired: false,
  externalAccountId: 'chatgpt-1',
  id: 'acc-1',
  planTier: 'plus',
};
const expired = { ...account, expired: true };

describe('resolveCodexLoginNotice', () => {
  it('holds a sandbox run back until there is a working login', () => {
    const inSandbox = { inSandbox: true };
    expect(resolveCodexLoginNotice({ account: null }, inSandbox)).toEqual({
      blocksSending: true,
      notice: 'signedOut',
    });
    expect(resolveCodexLoginNotice({ account: expired }, inSandbox)).toEqual({
      blocksSending: true,
      notice: 'expired',
    });
    expect(resolveCodexLoginNotice({ account }, inSandbox)).toEqual({ blocksSending: false });
  });

  it('never blocks a run on a cloud machine', () => {
    const onDevice = { inSandbox: false };
    expect(resolveCodexLoginNotice({ account: null, device: 'signed-out' }, onDevice)).toEqual({
      blocksSending: false,
      notice: 'signedOut',
    });
    expect(resolveCodexLoginNotice({ account, device: 'update-required' }, onDevice)).toEqual({
      blocksSending: false,
      notice: 'updateRequired',
    });
    expect(resolveCodexLoginNotice({ account: null, device: 'device' }, onDevice)).toEqual({
      blocksSending: false,
    });
  });

  it('says nothing before the login is read', () => {
    expect(resolveCodexLoginNotice(undefined, { inSandbox: true })).toEqual({
      blocksSending: false,
    });
  });
});
