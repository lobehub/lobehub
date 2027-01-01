import { describe, expect, it } from 'vitest';

import { getCodexCreditsView } from './codexQuotaView';

const view = (balance: string | null, options: { exhausted?: boolean; unlimited?: boolean } = {}) =>
  getCodexCreditsView(
    { balance, unlimited: options.unlimited ?? false },
    { exhausted: options.exhausted ?? false, locale: 'en-US' },
  );

describe('getCodexCreditsView', () => {
  it('formats the balance and its USD estimate', () => {
    expect(view('1250.75')).toEqual({ amount: '1,250.75', kind: 'balance', usd: '$50' });
    expect(view('12.5')).toEqual({ amount: '12.5', kind: 'balance', usd: '$0.5' });
  });

  it('hides a zero balance, written in any notation, while the limits still have room', () => {
    expect(view('0E-10')).toBeUndefined();
    expect(view('0')).toBeUndefined();
    expect(view('1E-10')).toBeUndefined();
  });

  it('shows a zero balance as 0, without an estimate, once a limit is used up', () => {
    expect(view('0E-10', { exhausted: true })).toEqual({ amount: '0', kind: 'balance' });
  });

  it('shows unlimited credits whatever the balance says', () => {
    expect(view(null, { unlimited: true })).toEqual({ kind: 'unlimited' });
    expect(view('0', { unlimited: true })).toEqual({ kind: 'unlimited' });
  });

  it('passes a balance it cannot read through as written', () => {
    expect(view('N/A')).toEqual({ amount: 'N/A', kind: 'balance' });
  });

  it('has nothing to show without credits', () => {
    expect(getCodexCreditsView(undefined, { exhausted: true, locale: 'en-US' })).toBeUndefined();
    expect(view(null)).toBeUndefined();
    expect(view('  ')).toBeUndefined();
  });
});
