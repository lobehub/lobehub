import { describe, expect, it } from 'vitest';

import type { AgentDocumentLoadRules } from './agentDocumentLoadPolicy';
import { matchesLoadRules, shouldInjectDocument } from './agentDocumentLoadPolicy';

const doc = (loadRules?: AgentDocumentLoadRules) => ({ loadRules });

describe('matchesLoadRules', () => {
  describe('missing or unknown rule', () => {
    it('loads when the document has no load rules', () => {
      expect(matchesLoadRules({}, {})).toBe(true);
    });

    it('loads when rule is not set', () => {
      expect(matchesLoadRules(doc({ keywords: ['x'] }), { currentUserMessage: 'nope' })).toBe(true);
    });

    it('falls back to loading for an unknown rule value', () => {
      const rules = { rule: 'by-magic' } as unknown as AgentDocumentLoadRules;
      expect(matchesLoadRules(doc(rules), {})).toBe(true);
    });
  });

  describe('always', () => {
    it('loads regardless of context', () => {
      expect(matchesLoadRules(doc({ rule: 'always' }), {})).toBe(true);
    });
  });

  describe('by-keywords', () => {
    const rules = (extra: Partial<AgentDocumentLoadRules> = {}): AgentDocumentLoadRules => ({
      keywords: ['alpha', 'beta'],
      rule: 'by-keywords',
      ...extra,
    });

    it('matches any keyword by default', () => {
      expect(matchesLoadRules(doc(rules()), { currentUserMessage: 'tell me about beta' })).toBe(
        true,
      );
    });

    it('does not match when no keyword is present', () => {
      expect(matchesLoadRules(doc(rules()), { currentUserMessage: 'gamma only' })).toBe(false);
    });

    it('any mode matches a single keyword', () => {
      const r = rules({ keywordMatchMode: 'any' });
      expect(matchesLoadRules(doc(r), { currentUserMessage: 'alpha' })).toBe(true);
    });

    it('all mode requires every keyword', () => {
      const r = rules({ keywordMatchMode: 'all' });
      expect(matchesLoadRules(doc(r), { currentUserMessage: 'alpha only' })).toBe(false);
      expect(matchesLoadRules(doc(r), { currentUserMessage: 'beta and alpha' })).toBe(true);
    });

    it('ignores case on both keywords and message', () => {
      const r = rules({ keywords: ['AlPhA'] });
      expect(matchesLoadRules(doc(r), { currentUserMessage: 'ALPHA!' })).toBe(true);
    });

    it('matches substrings, not whole words', () => {
      expect(matchesLoadRules(doc(rules()), { currentUserMessage: 'alphabet' })).toBe(true);
    });

    it('is false for empty or missing keywords', () => {
      expect(
        matchesLoadRules(doc({ keywords: [], rule: 'by-keywords' }), { currentUserMessage: 'a' }),
      ).toBe(false);
      expect(matchesLoadRules(doc({ rule: 'by-keywords' }), { currentUserMessage: 'a' })).toBe(
        false,
      );
    });

    it('ignores empty-string keywords so they cannot match everything', () => {
      const r = rules({ keywords: [''] });
      expect(matchesLoadRules(doc(r), { currentUserMessage: 'anything' })).toBe(false);
    });

    it('is false for an empty or missing message', () => {
      expect(matchesLoadRules(doc(rules()), { currentUserMessage: '' })).toBe(false);
      expect(matchesLoadRules(doc(rules()), {})).toBe(false);
    });
  });

  describe('by-regexp', () => {
    it('matches the message', () => {
      const r: AgentDocumentLoadRules = { regexp: '^deploy\\s+\\w+', rule: 'by-regexp' };
      expect(matchesLoadRules(doc(r), { currentUserMessage: 'deploy prod' })).toBe(true);
      expect(matchesLoadRules(doc(r), { currentUserMessage: 'please deploy prod' })).toBe(false);
    });

    it('ignores case', () => {
      const r: AgentDocumentLoadRules = { regexp: 'invoice', rule: 'by-regexp' };
      expect(matchesLoadRules(doc(r), { currentUserMessage: 'INVOICE #1' })).toBe(true);
    });

    it('returns false instead of throwing on an invalid pattern', () => {
      const r: AgentDocumentLoadRules = { regexp: '([unclosed', rule: 'by-regexp' };
      expect(() => matchesLoadRules(doc(r), { currentUserMessage: 'x' })).not.toThrow();
      expect(matchesLoadRules(doc(r), { currentUserMessage: 'x' })).toBe(false);
    });

    it('is false for a missing or empty pattern or message', () => {
      expect(matchesLoadRules(doc({ rule: 'by-regexp' }), { currentUserMessage: 'x' })).toBe(false);
      expect(
        matchesLoadRules(doc({ regexp: '', rule: 'by-regexp' }), { currentUserMessage: 'x' }),
      ).toBe(false);
      expect(
        matchesLoadRules(doc({ regexp: 'x', rule: 'by-regexp' }), { currentUserMessage: '' }),
      ).toBe(false);
      expect(matchesLoadRules(doc({ regexp: 'x', rule: 'by-regexp' }), {})).toBe(false);
    });

    it('does not load for patterns with nested repetition', () => {
      const r: AgentDocumentLoadRules = { regexp: '^(a+)+$', rule: 'by-regexp' };
      const start = performance.now();
      expect(matchesLoadRules(doc(r), { currentUserMessage: `${'a'.repeat(40)}b` })).toBe(false);
      expect(performance.now() - start).toBeLessThan(1000);
    });
  });

  describe('by-time-range', () => {
    const range = (timeRange?: { from?: string; to?: string }): AgentDocumentLoadRules => ({
      rule: 'by-time-range',
      timeRange,
    });
    const at = (iso: string) => ({ currentTime: new Date(iso) });

    it('loads inside the range', () => {
      const r = range({ from: '2026-01-01T00:00:00Z', to: '2026-12-31T00:00:00Z' });
      expect(matchesLoadRules(doc(r), at('2026-06-01T00:00:00Z'))).toBe(true);
    });

    it('does not load before or after the range', () => {
      const r = range({ from: '2026-01-01T00:00:00Z', to: '2026-12-31T00:00:00Z' });
      expect(matchesLoadRules(doc(r), at('2025-12-31T23:59:59Z'))).toBe(false);
      expect(matchesLoadRules(doc(r), at('2027-01-01T00:00:00Z'))).toBe(false);
    });

    it('treats both ends as inclusive', () => {
      const r = range({ from: '2026-01-01T00:00:00Z', to: '2026-12-31T00:00:00Z' });
      expect(matchesLoadRules(doc(r), at('2026-01-01T00:00:00Z'))).toBe(true);
      expect(matchesLoadRules(doc(r), at('2026-12-31T00:00:00Z'))).toBe(true);
    });

    it('treats a missing bound as open-ended', () => {
      const fromOnly = range({ from: '2026-01-01T00:00:00Z' });
      expect(matchesLoadRules(doc(fromOnly), at('2099-01-01T00:00:00Z'))).toBe(true);
      expect(matchesLoadRules(doc(fromOnly), at('2025-01-01T00:00:00Z'))).toBe(false);

      const toOnly = range({ to: '2026-01-01T00:00:00Z' });
      expect(matchesLoadRules(doc(toOnly), at('1999-01-01T00:00:00Z'))).toBe(true);
      expect(matchesLoadRules(doc(toOnly), at('2027-01-01T00:00:00Z'))).toBe(false);
    });

    it('always loads when no range is configured', () => {
      expect(matchesLoadRules(doc(range()), at('2026-01-01T00:00:00Z'))).toBe(true);
      expect(matchesLoadRules(doc(range({})), at('2026-01-01T00:00:00Z'))).toBe(true);
    });

    it('does not load when a bound is unparseable', () => {
      expect(matchesLoadRules(doc(range({ from: 'not-a-date' })), at('2026-01-01T00:00:00Z'))).toBe(
        false,
      );
      expect(matchesLoadRules(doc(range({ to: 'nope' })), at('2026-01-01T00:00:00Z'))).toBe(false);
    });

    it('uses the real clock when currentTime is omitted', () => {
      expect(matchesLoadRules(doc(range({ from: '2000-01-01T00:00:00Z' })), {})).toBe(true);
      expect(matchesLoadRules(doc(range({ to: '2000-01-01T00:00:00Z' })), {})).toBe(false);
    });
  });
});

describe('shouldInjectDocument', () => {
  it('delegates to matchesLoadRules', () => {
    const r: AgentDocumentLoadRules = { keywords: ['a'], rule: 'by-keywords' };
    expect(shouldInjectDocument(doc(r), { currentUserMessage: 'a' })).toBe(true);
    expect(shouldInjectDocument(doc(r), { currentUserMessage: 'b' })).toBe(false);
  });
});
