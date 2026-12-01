import { describe, expect, it } from 'vitest';

import type { PipelineContext } from '../../types';
import { OnboardingActionHintInjector } from '../OnboardingActionHintInjector';
import type { OnboardingContextInjectorConfig } from '../OnboardingContextInjector';
import { OnboardingContextInjector } from '../OnboardingContextInjector';
import { OnboardingSyntheticStateInjector } from '../OnboardingSyntheticStateInjector';

const createContext = (messages: object[]): PipelineContext => ({
  initialState: { messages: [] },
  isAborted: false,
  messages: messages as PipelineContext['messages'],
  metadata: {},
});

const config: OnboardingContextInjectorConfig = {
  enabled: true,
  onboardingContext: {
    personaContent: 'Line A\nLine B\n',
    phaseGuidance: 'Phase: Discovery. Ask about work.',
    soulContent: '# SOUL\n\n## Identity\nname: Cat\n',
    userInfo: { displayName: 'Arvin' },
  },
};

describe('OnboardingSyntheticStateInjector', () => {
  it('renders soul and persona with 1-based line numbers in the state result', async () => {
    const result = await new OnboardingSyntheticStateInjector(config).process(
      createContext([
        { content: 'System role', role: 'system' },
        { content: 'Hello', role: 'user' },
      ]),
    );

    const toolMsg = result.messages.find((msg) => msg.role === 'tool');
    const content = toolMsg?.content as string;

    expect(content).toContain(
      ' 1→# SOUL\n 2→\n 3→## Identity\n 4→name: Cat\n</current_soul_document>',
    );
    expect(content).toContain(' 1→Line A\n 2→Line B\n</current_user_persona>');
  });

  it('places the state pair right after the last user message', async () => {
    const result = await new OnboardingSyntheticStateInjector(config).process(
      createContext([
        { content: 'Hello', role: 'user' },
        { content: 'Hi', role: 'assistant' },
        { content: 'I write docs', role: 'user' },
      ]),
    );

    expect(result.messages.map((msg) => msg.role)).toEqual([
      'user',
      'assistant',
      'user',
      'assistant',
      'tool',
    ]);
    expect(result.messages[4].tool_call_id).toBe(result.messages[3].tool_calls[0].id);
  });

  it('delivers phase guidance and documents exactly once across the onboarding providers', async () => {
    let context = createContext([
      { content: 'System role', role: 'system' },
      { content: 'Hello', role: 'user' },
    ]);
    context = await new OnboardingContextInjector(config).process(context);
    context = await new OnboardingSyntheticStateInjector(config).process(context);
    context = await new OnboardingActionHintInjector(config).process(context);

    const contents = context.messages.map((msg) => String(msg.content)).join('\n');
    const count = (needle: string) => contents.split(needle).length - 1;

    expect(count('Phase: Discovery. Ask about work.')).toBe(1);
    expect(count('</current_soul_document>')).toBe(1);
    expect(count('</current_user_persona>')).toBe(1);
    expect(count('</user_info>')).toBe(1);
  });
});
