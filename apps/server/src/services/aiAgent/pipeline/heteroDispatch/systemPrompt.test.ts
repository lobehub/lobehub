import { lobeHubSystemPrompt } from '@lobechat/heterogeneous-agents/protocol';
import { describe, expect, it } from 'vitest';

import { buildHeteroSystemPrompt } from './systemPrompt';

describe('buildHeteroSystemPrompt', () => {
  it("puts LobeHub's rules first and the agent's core instruction last", () => {
    expect(buildHeteroSystemPrompt('claude-code', '  Answer in Chinese.\n')).toBe(
      `${lobeHubSystemPrompt}\n\nAnswer in Chinese.`,
    );
  });

  it('still sends the rules to an agent without a core instruction', () => {
    expect(buildHeteroSystemPrompt('claude-code', undefined)).toBe(lobeHubSystemPrompt);
    expect(buildHeteroSystemPrompt('claude-code', '   ')).toBe(lobeHubSystemPrompt);
  });

  it('sends nothing to an agent that runs on its own system prompt alone', () => {
    expect(buildHeteroSystemPrompt('codex', 'Answer in Chinese.')).toBeUndefined();
  });
});
