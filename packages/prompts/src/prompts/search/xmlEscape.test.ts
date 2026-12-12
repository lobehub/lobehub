import { describe, expect, it } from 'vitest';

import { agentIdentityPrompt } from '../agentIdentity';
import { escapeXml, escapeXmlAttr, escapeXmlContent } from './xmlEscape';

const ALL_SPECIALS = `& < > " '`;

describe.each([
  ['escapeXml', escapeXml],
  ['escapeXmlAttr', escapeXmlAttr],
  ['escapeXmlContent', escapeXmlContent],
])('%s empty input', (_name, fn) => {
  it('returns an empty string for null, undefined and empty string', () => {
    expect(fn(null)).toBe('');
    expect(fn(undefined)).toBe('');
    expect(fn('')).toBe('');
  });

  it('leaves text without special characters untouched', () => {
    expect(fn('plain text 你好 123')).toBe('plain text 你好 123');
  });
});

describe('escapeXml', () => {
  it('escapes & < > " and apostrophe', () => {
    expect(escapeXml(ALL_SPECIALS)).toBe('&amp; &lt; &gt; &quot; &apos;');
  });

  it('escapes & first so entities it produces are not double escaped within one pass', () => {
    expect(escapeXml('<a>')).toBe('&lt;a&gt;');
    expect(escapeXml('"')).toBe('&quot;');
  });
});

describe('escapeXmlAttr', () => {
  it('escapes & < > and double quote but keeps the apostrophe', () => {
    expect(escapeXmlAttr(ALL_SPECIALS)).toBe("&amp; &lt; &gt; &quot; '");
  });

  it('cannot break out of a double-quoted attribute', () => {
    expect(`name="${escapeXmlAttr('x" onload="evil')}"`).toBe('name="x&quot; onload=&quot;evil"');
  });
});

describe('escapeXmlContent', () => {
  it('escapes only & < > and keeps both quote kinds', () => {
    expect(escapeXmlContent(ALL_SPECIALS)).toBe(`&amp; &lt; &gt; " '`);
  });
});

describe('idempotence', () => {
  it('is NOT idempotent: already-escaped input is escaped again', () => {
    expect(escapeXml('&amp;')).toBe('&amp;amp;');
    expect(escapeXmlAttr('&lt;')).toBe('&amp;lt;');
    expect(escapeXmlContent('&gt;')).toBe('&amp;gt;');
    expect(escapeXmlContent(escapeXmlContent('<'))).toBe('&amp;lt;');
  });
});

describe('integration through agentIdentityPrompt', () => {
  it('lands an escaped agent name in the identity prompt', () => {
    const prompt = agentIdentityPrompt({ name: 'A&B <x> "q"' });

    expect(prompt).toContain('<name>A&amp;B &lt;x&gt; "q"</name>');
    expect(prompt).toContain('knows you as "A&amp;B &lt;x&gt; "q""');
    expect(prompt).not.toContain('<x>');
  });
});
