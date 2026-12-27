import { describe, expect, it } from 'vitest';

import { chainAgentCoverPlace } from '../agentCoverPlace';

describe('chainAgentCoverPlace', () => {
  it('hands over what the card says and leaves out what it does not', () => {
    const { messages } = chainAgentCoverPlace({
      name: 'Su <Mang>',
      profile: {
        artworkDirection: 'teal jacket',
        characterNotes: [{ description: 'One for every argument won', title: 'Persimmons' }],
        mbti: 'ENTP',
      },
      title: 'AI Researcher',
    });
    const content = messages[1].content as string;

    expect(content).toContain('Persimmons');
    expect(content).toContain('teal jacket');
    expect(content).toContain('name="Su &lt;Mang&gt;"');
    expect(content).not.toContain('traits');
    expect(content).not.toContain('ENTP');
  });

  it('works for an agent without a card', () => {
    const { messages } = chainAgentCoverPlace({ description: 'Plans trips', name: 'Coco' });

    expect(messages[1].content).toContain('<card>{}</card>');
    expect(messages[1].content).toContain('Plans trips');
  });
});
