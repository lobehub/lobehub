import {
  createWebOnboardingToolResult,
  formatWebOnboardingStateMessage,
} from '@lobechat/builtin-tool-web-onboarding/utils';
import { describe, expect, it } from 'vitest';

describe('web onboarding tool result helpers', () => {
  it('keeps tool action content message-first', () => {
    const result = createWebOnboardingToolResult({
      content: 'Saved full name and interests.',
      savedFields: ['fullName', 'interests'],
      success: true,
    });

    expect(result.content).toBe('Saved full name and interests.');
    expect(result.state).toEqual({
      isError: false,
      savedFields: ['fullName', 'interests'],
      success: true,
    });
    expect(result.content.trim().startsWith('{')).toBe(false);
  });

  it('formats onboarding state as a plain-language summary', () => {
    const message = formatWebOnboardingStateMessage({
      finished: false,
      missingStructuredFields: ['fullName'],
      phase: 'discovery',
      topicId: 'topic-1',
      version: 1,
    });

    expect(message).toContain('Structured fields still needed: full name.');
    expect(message).toContain('Phase: Discovery');
    expect(message).toContain(
      'Questioning rule: prefer the `lobe-user-interaction____askUserQuestion` tool call for structured collection or explicit UI input. For natural exploratory questions, plain text is allowed.',
    );
  });
});
