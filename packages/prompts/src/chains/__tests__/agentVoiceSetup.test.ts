import { describe, expect, it } from 'vitest';

import { chainAgentVoiceSetup } from '../agentVoiceSetup';

describe('chainAgentVoiceSetup', () => {
  it('writes from the picked lines, the agent itself and the opening it has', () => {
    const user = chainAgentVoiceSetup({
      lines: ['诶 等等 <数>', '行吧 算你对'],
      locale: 'zh-CN',
      name: '苏芒',
      openingMessage: '我是苏芒。',
      systemRole: 'x'.repeat(5000),
      title: 'AI "Researcher"',
      typing: ' 短句 ',
    }).messages[1].content as string;

    expect(user).toContain('<agent name="苏芒" role="AI &quot;Researcher&quot;">');
    expect(user).toContain('<lines>诶 等等 &lt;数&gt;\n行吧 算你对</lines>');
    expect(user).toContain('<typing>短句</typing>');
    expect(user).toContain('<current_opening>我是苏芒。</current_opening>');
    expect(user).toContain('"zh-CN"');
    expect(user).not.toContain('x'.repeat(4001));
  });
});
