import { describe, expect, it } from 'vitest';

import { agentIdentityPrompt, speakingStylePrompt } from './index';

describe('agentIdentityPrompt', () => {
  it('renders name and title with the name as the primary label', () => {
    const result = agentIdentityPrompt({ name: '芙莉莲', title: '魔法使' });

    expect(result).toContain('<name>芙莉莲</name>');
    expect(result).toContain('<title>魔法使</title>');
    expect(result).toContain('The user knows you as "芙莉莲"');
  });

  it('falls back to the title as label when there is no name', () => {
    const result = agentIdentityPrompt({ title: 'Health Assistant' });

    expect(result).not.toContain('<name>');
    expect(result).toContain('<title>Health Assistant</title>');
    expect(result).toContain('The user knows you as "Health Assistant"');
  });

  it('treats blank values as absent', () => {
    expect(agentIdentityPrompt({ name: '  ', title: '' })).toBe('');
    expect(agentIdentityPrompt({})).toBe('');
  });

  it('adds how the agent talks, also when it has no name or title', () => {
    const named = agentIdentityPrompt({ name: '苏芒', speakingStyle: ' 嘴硬心软，短句 ' });
    expect(named).toContain('<name>苏芒</name>');
    expect(named).toContain('<style>嘴硬心软，短句</style>');

    const styleOnly = agentIdentityPrompt({ speakingStyle: '短句' });
    expect(styleOnly).toBe(speakingStylePrompt('短句'));
    expect(styleOnly).not.toContain('<agent_identity>');
  });

  it('says nothing about a style that is not set', () => {
    expect(agentIdentityPrompt({ name: 'A', speakingStyle: '  ' })).not.toContain('speaking_style');
    expect(speakingStylePrompt(undefined)).toBe('');
  });

  it('escapes XML-sensitive characters', () => {
    const result = agentIdentityPrompt({ name: 'A <&> B' });

    expect(result).toContain('<name>A &lt;&amp;&gt; B</name>');
    expect(result).not.toContain('<name>A <&> B</name>');
  });

  it('covers how the agent types, and keeps samples and handed-over text apart from it', () => {
    const prompt = speakingStylePrompt('短句');

    expect(prompt).toContain('how you type');
    expect(prompt).toContain('not a script');
    expect(prompt).toContain('full standard punctuation');
  });
});
