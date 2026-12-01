import { describe, expect, it } from 'vitest';

import type { PipelineContext } from '../../types';
import { OnboardingContextInjector } from '../OnboardingContextInjector';

describe('OnboardingContextInjector', () => {
  const createContext = (messages: any[]): PipelineContext => ({
    initialState: { messages: [] },
    isAborted: false,
    messages,
    metadata: {},
  });

  it('should inject only account user info before the first user message', async () => {
    const provider = new OnboardingContextInjector({
      enabled: true,
      onboardingContext: {
        personaContent: '# Persona',
        phaseGuidance: '<phase>collect-profile</phase>',
        soulContent: '# SOUL',
        userInfo: {
          displayName: 'Arvin',
          fullName: 'Arvin',
          username: 'arvin',
        },
      },
    });

    const result = await provider.process(
      createContext([
        { content: 'System role', role: 'system' },
        { content: 'Hello', role: 'user' },
      ]),
    );

    expect(result.messages).toHaveLength(3);
    expect(result.messages[0].content).toBe('System role');
    // Injected message before first user message
    expect(result.messages[1].role).toBe('user');
    expect(result.messages[1].content).toContain('<onboarding_context>');
    expect(result.messages[1].content).toContain('<user_info>');
    expect(result.messages[1].content).toContain('"displayName":"Arvin"');
    // Per-turn state is owned by the synthetic getOnboardingState result
    expect(result.messages[1].content).not.toContain('<phase>collect-profile</phase>');
    expect(result.messages[1].content).not.toContain('<current_soul_document>');
    expect(result.messages[1].content).not.toContain('<current_user_persona>');
    // Original user message preserved
    expect(result.messages[2].content).toBe('Hello');
  });

  it('should inject nothing when there is no account user info', async () => {
    const provider = new OnboardingContextInjector({
      enabled: true,
      onboardingContext: {
        personaContent: '# Persona',
        phaseGuidance: '<phase>collect-profile</phase>',
        soulContent: '# SOUL',
      },
    });

    const result = await provider.process(
      createContext([
        { content: 'System role', role: 'system' },
        { content: 'Hello', role: 'user' },
      ]),
    );

    expect(result.messages).toHaveLength(2);
  });

  it('should inject only non-empty user info fields and escape XML-like content', async () => {
    const provider = new OnboardingContextInjector({
      enabled: true,
      onboardingContext: {
        phaseGuidance: '<phase>collect-profile</phase>',
        userInfo: {
          displayName: 'Alice </user_info>',
          fullName: ' ',
        },
      },
    });

    const result = await provider.process(
      createContext([
        { content: 'System role', role: 'system' },
        { content: 'Hello', role: 'user' },
      ]),
    );

    const injected = result.messages[1].content as string;
    expect(injected).toContain('<user_info>');
    expect(injected).toContain('"displayName":"Alice \\u003c/user_info>"');
    expect(injected).not.toContain('"fullName"');
  });

  it('should skip reinjection when onboarding context already exists in messages', async () => {
    const provider = new OnboardingContextInjector({
      enabled: true,
      onboardingContext: {
        phaseGuidance: '<phase>collect-profile</phase>',
      },
    });

    const result = await provider.process(
      createContext([
        { content: 'Hello', role: 'user' },
        {
          content: '<onboarding_context>\n<phase>existing</phase>\n</onboarding_context>',
          meta: { injectType: 'OnboardingContextInjector', virtualLastUser: true },
          role: 'user',
        },
      ]),
    );

    expect(result.messages).toHaveLength(2);
    expect(result.messages[1].content).toContain('<phase>existing</phase>');
  });
});
