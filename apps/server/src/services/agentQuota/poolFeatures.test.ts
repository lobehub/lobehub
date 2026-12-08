import { describe, expect, it } from 'vitest';

import { isPoolEnabled, isPoolReorderEnabled } from './poolFeatures';

describe('isPoolReorderEnabled', () => {
  it('opens a personal scope by user id and a workspace by workspace id', () => {
    const flags = { account_pool_reorder: ['user-a'], account_pool_reorder_workspaces: ['ws-1'] };

    expect(isPoolReorderEnabled(flags, 'user-a')).toBe(true);
    expect(isPoolReorderEnabled(flags, 'user-b')).toBe(false);
    expect(isPoolReorderEnabled(flags, 'user-b', 'ws-1')).toBe(true);
    // A listed user does not open the workspaces they belong to.
    expect(isPoolReorderEnabled(flags, 'user-a', 'ws-2')).toBe(false);
  });

  it('treats true as everyone and an unset flag as off', () => {
    expect(
      isPoolReorderEnabled(
        { account_pool_reorder: true, account_pool_reorder_workspaces: true },
        'u',
        'ws',
      ),
    ).toBe(true);
    expect(isPoolReorderEnabled({ account_pool_reorder: true }, 'u')).toBe(true);
    expect(isPoolReorderEnabled({}, 'u')).toBe(false);
    expect(isPoolReorderEnabled({}, 'u', 'ws')).toBe(false);
  });
});

describe('isPoolEnabled', () => {
  it('is off unless a flag opens the scope', () => {
    expect(isPoolEnabled({}, 'u')).toBe(false);
    expect(isPoolEnabled({}, 'u', 'ws')).toBe(false);
    expect(isPoolEnabled({ account_pool: false }, 'u')).toBe(false);
  });

  it('opens a personal scope by user id and a workspace by workspace id', () => {
    const flags = { account_pool: ['user-a'], account_pool_workspaces: ['ws-1'] };

    expect(isPoolEnabled(flags, 'user-a')).toBe(true);
    expect(isPoolEnabled(flags, 'user-b')).toBe(false);
    expect(isPoolEnabled(flags, 'user-b', 'ws-1')).toBe(true);
    // A listed user does not open the workspaces they belong to, nor the reverse.
    expect(isPoolEnabled(flags, 'user-a', 'ws-2')).toBe(false);
    expect(isPoolEnabled({ account_pool_workspaces: true }, 'u')).toBe(false);
  });
});
