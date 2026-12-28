import { CredsApiName, CredsIdentifier } from '@lobechat/builtin-tool-creds';
import { LobeAgentApiName, LobeAgentIdentifier } from '@lobechat/builtin-tool-lobe-agent';
import {
  UserInteractionApiName,
  UserInteractionIdentifier,
} from '@lobechat/builtin-tool-user-interaction';
import { describe, expect, it } from 'vitest';

import {
  isApprovalBackedInteraction,
  isCustomInteractionIdentifier,
  prepareCustomInteractionSubmit,
  toApprovalDecision,
} from './customInteractionHandlers';

describe('customInteractionHandlers', () => {
  it.each([
    [LobeAgentIdentifier, LobeAgentApiName.askUserQuestion],
    [UserInteractionIdentifier, UserInteractionApiName.askUserQuestion],
    ['builtin-user-interaction', UserInteractionApiName.askUserQuestion],
  ])('persists structured ask-user answers for %s', async (identifier, apiName) => {
    const payload = {
      'How broad should this pass be?': 'Focused',
      'Which surfaces?': ['Chat', 'Settings'],
      '__supplement__': 'Keep the existing behavior.',
    };

    const result = await prepareCustomInteractionSubmit(identifier, payload, apiName);

    expect(result).toEqual({
      // createUserMessage must stay false: the completed tool card already
      // renders the answers, so a synthetic user message would duplicate them
      // in the client runtime.
      options: { createUserMessage: false, pluginState: { askUserAnswers: payload } },
      payload,
    });
  });

  it.each(['lobe-user-interaction', 'builtin-user-interaction'])(
    'renders a %s question as a form instead of approve / reject',
    (identifier) => {
      expect(isCustomInteractionIdentifier(identifier, 'askUserQuestion')).toBe(true);
    },
  );

  it.each(['codex', 'devin', 'droid', 'opencode', 'qoder'])(
    'routes %s tools through the heterogeneous custom flow',
    (type) => {
      expect(isCustomInteractionIdentifier(type, 'askUserQuestion')).toBe(true);
    },
  );

  describe('approval-backed forms (lobe-creds requestCredsInput)', () => {
    it('renders as a custom form', () => {
      expect(isApprovalBackedInteraction(CredsIdentifier, CredsApiName.requestCredsInput)).toBe(
        true,
      );
      expect(isCustomInteractionIdentifier(CredsIdentifier, CredsApiName.requestCredsInput)).toBe(
        true,
      );
      expect(isApprovalBackedInteraction(CredsIdentifier, CredsApiName.injectCredsToSandbox)).toBe(
        false,
      );
      expect(isApprovalBackedInteraction('lobe-browser', 'signIn')).toBe(true);
      expect(isCustomInteractionIdentifier('lobe-browser', 'signIn')).toBe(true);
      expect(isCustomInteractionIdentifier('lobe-browser', 'forgetSignIns')).toBe(false);
    });

    it('turns submit into a plain approval that drops the payload', () => {
      const decision = toApprovalDecision({
        payload: { OPENAI_API_KEY: 'sk-test-secret-value' },
        type: 'submit',
      });

      expect(decision).toEqual({ type: 'approve' });
      expect(JSON.stringify(decision)).not.toContain('sk-test-secret-value');
    });

    it('turns skip and cancel into reject-and-continue', () => {
      expect(toApprovalDecision({ reason: 'not now', type: 'skip' })).toEqual({
        reason: 'not now',
        type: 'reject',
      });
      expect(toApprovalDecision({ type: 'cancel' })).toEqual({ reason: undefined, type: 'reject' });
    });
  });
});
