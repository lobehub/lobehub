import { describe, expect, it } from 'vitest';

import { classifyToolInterventionPresentation } from './intervention';

describe('classifyToolInterventionPresentation', () => {
  it('renders native Codex questions as a form', () => {
    expect(classifyToolInterventionPresentation('codex', 'askUserQuestion')).toEqual({
      interactionKind: 'question',
      surface: 'form',
    });
  });
  it('renders Copilot and Devin questions and Devin permissions as forms', () => {
    expect(classifyToolInterventionPresentation('copilot', 'askUserQuestion')).toEqual({
      interactionKind: 'question',
      surface: 'form',
    });
    expect(classifyToolInterventionPresentation('devin', 'askUserQuestion')).toEqual({
      interactionKind: 'question',
      surface: 'form',
    });
    expect(classifyToolInterventionPresentation('devin', 'requestPermission')).toEqual({
      interactionKind: 'custom',
      surface: 'form',
    });
  });

  it.each(['lobe-user-interaction', 'builtin-user-interaction'])(
    'renders a %s question as a form, not an approval',
    (identifier) => {
      expect(classifyToolInterventionPresentation(identifier, 'askUserQuestion')).toEqual({
        interactionKind: 'question',
        surface: 'form',
      });
    },
  );

  it.each(['lobe-creds', 'builtin-vaults'])(
    'keeps the %s secure credential form an approval that only its card can resolve',
    (identifier) => {
      expect(classifyToolInterventionPresentation(identifier, 'requestCredsInput')).toEqual({
        interactionKind: 'tool_approval',
        surface: 'form',
      });
      expect(classifyToolInterventionPresentation(identifier, 'injectCredsToSandbox')).toEqual({
        interactionKind: 'tool_approval',
        surface: 'binary',
      });
    },
  );

  it.each(['lobe-creds', 'builtin-vaults'])(
    'requires opening the %s device credential consent card instead of approving a batch or notification',
    (identifier) => {
      expect(classifyToolInterventionPresentation(identifier, 'authorizeDeviceCredential')).toEqual(
        {
          interactionKind: 'tool_approval',
          surface: 'form',
        },
      );
    },
  );
});
