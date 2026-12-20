import { describe, expect, it } from 'vitest';

import { agentProfile, messageTimestamp, routeInstructions } from './environment';
import { inlineVisualsMaterial } from './toolInstructions';

describe('loop environment projection', () => {
  it('uses only authorized route segments and the public origin', () => {
    const personal = routeInstructions('https://app.test/hidden?private=1#more');
    expect(personal).toContain('https://app.test/agent/');
    expect(personal).not.toMatch(/hidden|private|more/);
    expect(routeInstructions('https://app.test/', { slug: 'studio' })).toContain(
      'https://app.test/studio/agent/',
    );
    expect(routeInstructions('https://app.test/', {})).toBe('');
    expect(routeInstructions('https://app.test/', { slug: '../../bad' })).toBe('');
    expect(routeInstructions('https://name:password@app.test/')).toBe('');
    expect(routeInstructions('file:///workspace')).toBe('');
  });
  it('escapes display names and omits unused profile fields', () => {
    expect(agentProfile({})).toBe('');
    expect(agentProfile({ name: '<tag>', title: 'Helper' })).toContain('&lt;tag&gt;');
  });
  it('keeps the sent time on the user message and never synthesizes one on re-read', () => {
    expect(messageTimestamp('msg', null)).toBeUndefined();
    expect(messageTimestamp('msg', { sentAt: 'yesterday' })).toBeUndefined();
    const metadata = { sentAt: { time: '2026-12-11T23:52:07+08:00', timezone: 'Asia/Shanghai' } };
    const part = messageTimestamp('msg', metadata);
    expect(part).toMatchObject({ id: 'sent-at:msg', kind: 'text', origin: 'sent-at' });
    expect(part?.text).toContain('weekday="Friday"');
    expect(messageTimestamp('msg', metadata)).toEqual(part);
    expect(messageTimestamp('other', metadata)?.version).not.toBe(part?.version);
  });
  it('uses the shared model-specific inline rendering policy', () => {
    expect(inlineVisualsMaterial('gpt-5.4-nano')).toBeUndefined();
    expect(inlineVisualsMaterial('g24-tools')).toMatchObject({
      kind: 'instruction',
      origin: 'builtin-tools',
    });
  });
});
