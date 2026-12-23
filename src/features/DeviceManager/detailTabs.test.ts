import { describe, expect, it } from 'vitest';

import { resolveDetailTab } from './detailTabs';

const all = { canOperate: true, showConnect: true };
const none = { canOperate: false, showConnect: false };

describe('resolveDetailTab', () => {
  it('opens the tab the link names', () => {
    expect(resolveDetailTab('files', none)).toBe('files');
    expect(resolveDetailTab('terminal', all)).toBe('terminal');
    expect(resolveDetailTab('connect', all)).toBe('connect');
  });

  it('falls back to the overview for a missing or unknown tab', () => {
    expect(resolveDetailTab(null, all)).toBe('overview');
    expect(resolveDetailTab('shell', all)).toBe('overview');
  });

  it('keeps the terminal from a caller who may not operate the device', () => {
    expect(resolveDetailTab('terminal', { canOperate: false, showConnect: true })).toBe('overview');
  });

  it('keeps the Connect tab out of builds without it', () => {
    expect(resolveDetailTab('connect', { canOperate: true, showConnect: false })).toBe('overview');
  });
});
