import type { CodexQuotaSnapshot } from '@lobechat/electron-client-ipc';

// Reference API usage value from the published Codex token rates.
// https://learn.chatgpt.com/docs/pricing#token-rates
const ESTIMATED_USD_PER_CODEX_CREDIT = 0.04;

export type CodexCreditsView =
  { amount: string; kind: 'balance'; usd?: string } | { kind: 'unlimited' };

interface CodexCreditsViewOptions {
  /** A limit is used up, so credits are what would keep runs going. */
  exhausted: boolean;
  locale?: string;
}

/**
 * The credits line of the Codex panel, or nothing when it would only add
 * noise. Codex reports the balance as a decimal string (`0E-10` for none), so
 * it is read as a number before it is shown. A zero balance matters only
 * once a limit is used up.
 */
export const getCodexCreditsView = (
  credits: CodexQuotaSnapshot['credits'],
  { exhausted, locale }: CodexCreditsViewOptions,
): CodexCreditsView | undefined => {
  if (!credits) return;
  if (credits.unlimited) return { kind: 'unlimited' };

  const text = credits.balance?.trim();
  if (!text) return;

  const balance = Number(text);
  if (!Number.isFinite(balance)) return { amount: text, kind: 'balance' };

  const amount = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
    Math.max(0, balance),
  );
  // Below what two decimals can show, a balance reads as zero.
  if (balance < 0.005) return exhausted ? { amount, kind: 'balance' } : undefined;

  const estimate = balance * ESTIMATED_USD_PER_CODEX_CREDIT;
  const usd = new Intl.NumberFormat(locale, {
    currency: 'USD',
    currencyDisplay: 'narrowSymbol',
    maximumFractionDigits: estimate < 1 ? 2 : 0,
    minimumFractionDigits: 0,
    style: 'currency',
  }).format(estimate);

  return { amount, kind: 'balance', usd };
};
