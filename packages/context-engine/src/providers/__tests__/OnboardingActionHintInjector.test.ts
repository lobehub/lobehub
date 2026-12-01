import { describe, expect, it } from 'vitest';

import type { PipelineContext } from '../../types';
import { OnboardingActionHintInjector } from '../OnboardingActionHintInjector';
import type { OnboardingContext } from '../OnboardingContextInjector';

const createContext = (messages: any[]): PipelineContext => ({
  initialState: { messages: [] },
  isAborted: false,
  messages,
  metadata: {},
});

const buildProvider = (phaseGuidance: string, context?: Partial<OnboardingContext>) =>
  new OnboardingActionHintInjector({
    enabled: true,
    onboardingContext: {
      ...context,
      personaContent: '# Persona',
      phaseGuidance,
      soulContent: '# SOUL',
    },
  });

describe('OnboardingActionHintInjector', () => {
  describe('agent identity reminder', () => {
    it('separates assistant naming from account displayName hints', async () => {
      const provider = buildProvider('Phase: Agent Identity. Name the assistant.', {
        userInfo: { displayName: 'anbex' },
      });
      const result = await provider.process(
        createContext([
          { content: 'sys', role: 'system' },
          { content: '叫你摸鱼大师，头像用 🎣', role: 'user' },
        ]),
      );

      const last = result.messages.at(-1);
      expect(last?.content).toContain('X is agentName');
      expect(last?.content).toContain('Y is agentEmoji');
      expect(last?.content).toContain('anbex');
      expect(last?.content).toContain('describe the user, not the assistant');
      expect(last?.content).toContain('Do NOT include fullName in the same saveUserQuestion call');
    });
  });

  describe('turn order reminder', () => {
    it('always warns against bundling a question into a tool-call message', async () => {
      const provider = buildProvider('Phase: User Identity. Learn who the user is.');
      const result = await provider.process(
        createContext([
          { content: 'sys', role: 'system' },
          { content: 'hi', role: 'user' },
        ]),
      );

      const last = result.messages.at(-1);
      expect(last?.content).toContain('TURN ORDER');
      expect(last?.content).toContain(
        'never put a user-facing question in the same message as a tool call',
      );
    });
  });

  describe('marketplace detection (Summary phase)', () => {
    const phaseGuidance = 'Phase: Summary. Wrap-up.';
    const PICKED_CLAIM = 'The user has picked assistants';
    const showCall = {
      content: '',
      role: 'assistant',
      tools: [
        {
          apiName: 'showAgentMarketplace',
          arguments: '{}',
          id: 'call_1',
          identifier: 'lobe-web-onboarding',
          type: 'default',
        },
      ],
    };
    const pendingResult = {
      content: 'Marketplace picker is now visible to the user.',
      plugin: { apiName: 'showAgentMarketplace', identifier: 'lobe-web-onboarding' },
      role: 'tool',
      tool_call_id: 'call_1',
    };

    const buildHint = async (messages: object[]) => {
      const result = await buildProvider(phaseGuidance).process(
        createContext([
          { content: 'sys', role: 'system' },
          { content: 'looks good', role: 'user' },
          ...messages,
        ]),
      );
      return result.messages.at(-1)?.content as string;
    };

    it('claims a pick when the picker result carries selectedAgentIds plugin state', async () => {
      const hint = await buildHint([
        showCall,
        { ...pendingResult, pluginState: { selectedAgentIds: ['agent-template-copywriter'] } },
      ]);
      expect(hint).toContain(PICKED_CLAIM);
    });

    it('claims a pick when the rewritten result content lists selectedTemplateIds', async () => {
      const hint = await buildHint([
        showCall,
        {
          ...pendingResult,
          content: 'User has finished picking.\nselectedTemplateIds: ["agent-template-copywriter"]',
        },
      ]);
      expect(hint).toContain(PICKED_CLAIM);
    });

    it('does not claim a pick while the picker is still pending', async () => {
      const hint = await buildHint([showCall, pendingResult]);
      expect(hint).not.toContain(PICKED_CLAIM);
      expect(hint).toContain('End this turn');
      expect(hint).not.toContain('call `finishOnboarding`');
    });

    it('does not claim a pick when the user replies after the picker without picking', async () => {
      const hint = await buildHint([
        showCall,
        pendingResult,
        { content: 'thanks, bye', role: 'assistant' },
        { content: 'all good', role: 'user' },
      ]);
      expect(hint).not.toContain(PICKED_CLAIM);
      expect(hint).toContain('call `finishOnboarding`');
    });

    it('does not claim a pick when the picker intervention was rejected', async () => {
      const hint = await buildHint([
        showCall,
        { ...pendingResult, content: '', pluginIntervention: { status: 'rejected' } },
      ]);
      expect(hint).not.toContain(PICKED_CLAIM);
      expect(hint).toContain('call `finishOnboarding`');
    });

    it('uses the not-opened branch when no prior showAgentMarketplace tool call exists', async () => {
      const provider = buildProvider(phaseGuidance);
      const result = await provider.process(
        createContext([
          { content: 'sys', role: 'system' },
          { content: 'hi', role: 'user' },
          { content: 'hello', role: 'assistant' },
        ]),
      );
      const last = result.messages.at(-1);
      expect(last?.role).toBe('user');
      expect(last?.content).toContain('THIS TURN call `showAgentMarketplace`');
      expect(last?.content).not.toContain('ALREADY opened');
    });

    it('detects DB-shape `tools` array with apiName=showAgentMarketplace', async () => {
      const provider = buildProvider(phaseGuidance);
      const result = await provider.process(
        createContext([
          { content: 'sys', role: 'system' },
          { content: 'hi', role: 'user' },
          {
            content: '',
            role: 'assistant',
            tools: [
              {
                apiName: 'showAgentMarketplace',
                arguments: '{}',
                id: 'call_1',
                identifier: 'lobe-web-onboarding',
                type: 'default',
              },
            ],
          },
        ]),
      );
      const last = result.messages.at(-1);
      expect(last?.content).toContain('ALREADY opened');
      expect(last?.content).not.toContain('THIS TURN call `showAgentMarketplace`');
    });

    it('detects OpenAI-shape `tool_calls` array as a fallback', async () => {
      const provider = buildProvider(phaseGuidance);
      const result = await provider.process(
        createContext([
          { content: 'sys', role: 'system' },
          { content: 'hi', role: 'user' },
          {
            content: '',
            role: 'assistant',
            tool_calls: [
              {
                function: {
                  arguments: '{}',
                  name: 'lobe-web-onboarding____showAgentMarketplace____builtin',
                },
                id: 'call_1',
                type: 'function',
              },
            ],
          },
        ]),
      );
      const last = result.messages.at(-1);
      expect(last?.content).toContain('ALREADY opened');
    });

    it('does not flag unrelated tool calls', async () => {
      const provider = buildProvider(phaseGuidance);
      const result = await provider.process(
        createContext([
          { content: 'sys', role: 'system' },
          { content: 'hi', role: 'user' },
          {
            content: '',
            role: 'assistant',
            tools: [
              {
                apiName: 'saveUserQuestion',
                arguments: '{}',
                id: 'call_1',
                identifier: 'lobe-web-onboarding',
                type: 'default',
              },
            ],
          },
        ]),
      );
      const last = result.messages.at(-1);
      expect(last?.content).toContain('THIS TURN call `showAgentMarketplace`');
      expect(last?.content).not.toContain('ALREADY opened');
    });
  });
});
