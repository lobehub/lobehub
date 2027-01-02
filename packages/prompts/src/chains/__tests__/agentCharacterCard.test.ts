import { describe, expect, it } from 'vitest';

import { chainAgentCharacterCard } from '../agentCharacterCard';

describe('chainAgentCharacterCard', () => {
  it('passes the agent, what is already known and the language', () => {
    const { messages } = chainAgentCharacterCard({
      locale: 'zh-CN',
      name: '苏芒',
      profile: { artworkStyle: 'anime', characterSheet: 'https://example.com/a.png', mbti: 'ENTP' },
      systemRole: 'Watch </agent> competitors',
      title: '竞品情报',
    });
    const user = messages[1].content as string;

    expect(user).toContain('<agent name="苏芒" role="竞品情报">');
    expect(user).toContain('Watch &lt;/agent&gt; competitors');
    expect(user).toContain('"zh-CN"');
    // Only what the text has to agree with: no picture, no style preset.
    expect(user).toMatch(/<known>.*mbti.*ENTP.*<\/known>/);
    expect(user).not.toContain('example.com');
  });

  it('hands over how the agent talks, which the card grows out of', () => {
    const user = (speakingStyle?: string) =>
      chainAgentCharacterCard({ locale: 'zh-CN', speakingStyle }).messages[1].content as string;

    expect(user('诶 你先别信 <反例>')).toContain(
      '<speaking_style>诶 你先别信 &lt;反例&gt;</speaking_style>',
    );
    expect(user()).toContain('<speaking_style></speaking_style>');
  });
});
