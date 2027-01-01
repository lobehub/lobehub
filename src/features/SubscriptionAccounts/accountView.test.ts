import { describe, expect, it } from 'vitest';

import {
  deriveAccountView,
  isHostedLoginAccount,
  matchesKeyword,
  meterWindows,
  needsHostedLoginRow,
  sortAccounts,
} from './accountView';

const NOW = Date.UTC(2026, 9, 24, 12);
const HOUR = 60 * 60 * 1000;

const reading = (limitType: string, utilization: number, resetsAt: number | null, at = NOW) => ({
  capturedAt: at,
  limitType,
  resetsAt,
  scopeKey: '',
  utilization,
});

describe('deriveAccountView', () => {
  it('bounds a used window whose provider reported no reset by one window from its capture', () => {
    const view = deriveAccountView(
      { enabled: true },
      [{ ...reading('session', 100, null, NOW - HOUR), windowMinutes: 300 }],
      NOW,
    );

    expect(view.status).toBe('exhausted');
    expect(view.session).toEqual({
      latestResetAt: NOW + 4 * HOUR,
      resetsAt: null,
      usedPercent: 100,
    });
  });

  it('sets no bound once such a window has aged out', () => {
    const view = deriveAccountView(
      { enabled: true },
      [{ ...reading('session', 100, null, NOW - 6 * HOUR), windowMinutes: 300 }],
      NOW,
    );

    expect(view.session).toEqual({ resetsAt: null, usedPercent: 0 });
  });

  it('keeps the main session when a newer Codex side bucket reports its own 5-hour window', () => {
    const view = deriveAccountView(
      { enabled: true },
      [
        reading('session', 30, NOW + HOUR, NOW - HOUR),
        { ...reading('session', 100, NOW + 2 * HOUR), scopeKey: 'codex_other' },
      ],
      NOW,
    );

    expect(view.status).toBe('available');
    expect(view.session).toEqual({ resetsAt: NOW + HOUR, usedPercent: 30 });
  });

  it('reports both windows and the newest sync time for an available account', () => {
    const view = deriveAccountView(
      { enabled: true },
      [
        reading('session', 30, NOW + HOUR, NOW - 2 * HOUR),
        reading('weekly_all', 40, NOW + 48 * HOUR),
      ],
      NOW,
    );

    expect(view.status).toBe('available');
    expect(view.session).toEqual({ resetsAt: NOW + HOUR, usedPercent: 30 });
    expect(view.weekly).toEqual({ resetsAt: NOW + 48 * HOUR, usedPercent: 40 });
    expect(view.lastSyncedAt).toBe(NOW);
  });

  it('marks a used-up window as exhausted and recovers at the latest blocking reset', () => {
    const view = deriveAccountView(
      { enabled: true },
      [reading('session', 100, NOW + HOUR), reading('weekly_all', 100, NOW + 24 * HOUR)],
      NOW,
    );

    expect(view.status).toBe('exhausted');
    expect(view.recoversAt).toBe(NOW + 24 * HOUR);
  });

  it('treats a used-up window that already rolled over as refilled', () => {
    const view = deriveAccountView(
      { enabled: true },
      [reading('weekly_all', 100, NOW - HOUR, NOW - 3 * HOUR)],
      NOW,
    );

    expect(view.status).toBe('available');
    expect(view.weekly).toEqual({ resetsAt: null, usedPercent: 0 });
  });

  it('keeps a disabled account disabled whatever its readings say', () => {
    const view = deriveAccountView(
      { enabled: false },
      [reading('weekly_all', 100, NOW + HOUR)],
      NOW,
    );

    expect(view.status).toBe('disabled');
    expect(view.weekly?.usedPercent).toBe(100);
  });

  it('reports no data before the account has any reading', () => {
    expect(deriveAccountView({ enabled: true }, undefined, NOW)).toEqual({
      lastSyncedAt: undefined,
      session: undefined,
      status: 'noData',
      weekly: undefined,
    });
  });
});

describe('meterWindows', () => {
  const window = { resetsAt: null, usedPercent: 0 };

  it('keeps both placeholders before any reading', () => {
    expect(meterWindows({})).toEqual(['session', 'weekly']);
  });

  it('draws no 5-hour meter for a plan without that limit (Claude Ultra)', () => {
    expect(meterWindows({ weekly: window })).toEqual(['weekly']);
  });

  it('draws both meters when the plan reports both', () => {
    expect(meterWindows({ session: window, weekly: window })).toEqual(['session', 'weekly']);
  });
});

describe('sortAccounts', () => {
  it('lists accounts in rotation first, then by provider and name', () => {
    const sorted = sortAccounts([
      { email: 'b@x.com', enabled: true, provider: 'codex' },
      { email: 'z@x.com', enabled: false, provider: 'claude-code' },
      { email: 'c@x.com', enabled: true, provider: 'claude-code' },
      { email: 'a@x.com', enabled: true, label: null, provider: 'claude-code' },
    ]);

    expect(sorted.map((a) => a.email)).toEqual(['a@x.com', 'c@x.com', 'b@x.com', 'z@x.com']);
  });
});

describe('matchesKeyword', () => {
  const account = { email: 'Dev@Example.com', label: 'Team Max', planTier: 'max' };

  it('matches the label, email or plan regardless of case', () => {
    expect(matchesKeyword(account, 'team')).toBe(true);
    expect(matchesKeyword(account, 'dev@example')).toBe(true);
    expect(matchesKeyword(account, 'MAX')).toBe(true);
  });

  it('keeps every account for a blank keyword and drops non-matches', () => {
    expect(matchesKeyword(account, '  ')).toBe(true);
    expect(matchesKeyword(account, 'codex')).toBe(false);
  });

  it('finds a Max 20x account by the Ultra name it is shown under', () => {
    const ultra = { planTier: 'max', rateLimitTier: 'default_claude_max_20x' };

    expect(matchesKeyword(ultra, 'ultra')).toBe(true);
    expect(matchesKeyword(ultra, 'max')).toBe(false);
  });
});

describe('isHostedLoginAccount', () => {
  const login = { externalAccountId: 'chatgpt-1', id: 'personal-row' };

  it('finds the same ChatGPT account under its workspace row', () => {
    const row = { externalAccountId: 'chatgpt-1', id: 'workspace-row', provider: 'codex' };
    expect(isHostedLoginAccount(row, login)).toBe(true);
    expect(isHostedLoginAccount({ ...row, externalAccountId: 'chatgpt-2' }, login)).toBe(false);
    expect(isHostedLoginAccount({ ...row, provider: 'claude-code' }, login)).toBe(false);
    expect(isHostedLoginAccount(row, null)).toBe(false);
  });

  it('never matches two accounts whose id is unknown', () => {
    const row = { externalAccountId: null, id: 'row-1', provider: 'codex' };
    expect(isHostedLoginAccount(row, { ...login, externalAccountId: null })).toBe(false);
    expect(isHostedLoginAccount(row, { externalAccountId: null, id: 'row-1' })).toBe(true);
  });
});

describe('needsHostedLoginRow', () => {
  const login = {
    email: 'me@example.com',
    expired: false,
    externalAccountId: 'chatgpt-1',
    id: 'personal-row',
    planTier: 'pro',
  };
  const claude = { externalAccountId: 'claude-1', id: 'claude-row', provider: 'claude-code' };
  const codex = { externalAccountId: 'chatgpt-1', id: 'workspace-row', provider: 'codex' };
  const base = {
    accounts: [claude],
    hasCloudMachine: true,
    keyword: '',
    login,
    visibility: 'all' as const,
  };

  it('never lists the login a second time beside its account', () => {
    expect(needsHostedLoginRow({ ...base, accounts: [claude, codex] })).toBe(false);
    // A search that leaves the account out must not bring a second row up either.
    expect(needsHostedLoginRow({ ...base, accounts: [claude, codex], keyword: 'me' })).toBe(false);
    expect(needsHostedLoginRow(base)).toBe(true);
    expect(needsHostedLoginRow({ ...base, accounts: [] })).toBe(true);
  });

  it('offers signing in only with a cloud machine to use it on', () => {
    expect(needsHostedLoginRow({ ...base, login: null })).toBe(true);
    expect(needsHostedLoginRow({ ...base, hasCloudMachine: false, login: null })).toBe(false);
    expect(needsHostedLoginRow({ ...base, keyword: 'codex', login: null })).toBe(false);
  });

  it('follows the filters as a private Codex account', () => {
    expect(needsHostedLoginRow({ ...base, provider: 'claude-code' })).toBe(false);
    expect(needsHostedLoginRow({ ...base, provider: 'codex' })).toBe(true);
    expect(needsHostedLoginRow({ ...base, visibility: 'workspace' })).toBe(false);
    expect(needsHostedLoginRow({ ...base, visibility: 'private' })).toBe(true);
    expect(needsHostedLoginRow({ ...base, keyword: 'other' })).toBe(false);
    expect(needsHostedLoginRow({ ...base, keyword: 'example' })).toBe(true);
  });
});
