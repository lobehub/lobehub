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

  it('keeps the secure credential form an approval that only its card can resolve', () => {
    expect(classifyToolInterventionPresentation('lobe-creds', 'requestCredsInput')).toEqual({
      interactionKind: 'tool_approval',
      surface: 'form',
    });
    expect(classifyToolInterventionPresentation('lobe-creds', 'injectCredsToSandbox')).toEqual({
      interactionKind: 'tool_approval',
      surface: 'binary',
    });
  });

  it('requires the card for a browser sign-in, where the user signs in', () => {
    expect(classifyToolInterventionPresentation('lobe-browser', 'signIn')).toEqual({
      interactionKind: 'tool_approval',
      surface: 'form',
    });
  });

  it('requires opening the device credential consent card instead of approving a batch or notification', () => {
    expect(classifyToolInterventionPresentation('lobe-creds', 'authorizeDeviceCredential')).toEqual(
      {
        interactionKind: 'tool_approval',
        surface: 'form',
      },
    );
  });
});
