import { describe, expect, it } from 'vitest';

import { AGENT_SPEAKING_LINE_COUNT, chainAgentSpeakingLines } from '../agentSpeakingLines';

describe('chainAgentSpeakingLines', () => {
  it('writes from the agent itself, its present style and the lines already passed over', () => {
    const { messages, schema } = chainAgentSpeakingLines({
      currentStyle: '嘴硬 <短句>',
      locale: 'zh-CN',
      name: '苏芒',
      seen: ['这个数哪来的', '行吧 算你对'],
      systemRole: 'x'.repeat(5000),
      title: 'AI "Researcher"',
    });
    const user = messages[1].content as string;

    expect(user).toContain('<agent name="苏芒" role="AI &quot;Researcher&quot;">');
    expect(user).toContain('<current_style>嘴硬 &lt;短句&gt;</current_style>');
    expect(user).toContain('<seen>这个数哪来的\n行吧 算你对</seen>');
    expect(user).toContain('"zh-CN"');
    expect(user).not.toContain('x'.repeat(4001));
    expect(schema.schema.properties.lines.description).toContain(`${AGENT_SPEAKING_LINE_COUNT}`);
  });

  it('needs nothing but a language', () => {
    const user = chainAgentSpeakingLines({ locale: 'en-US' }).messages[1].content;

    expect(user).toContain('<agent>');
    expect(user).toContain('<seen></seen>');
  });
});
