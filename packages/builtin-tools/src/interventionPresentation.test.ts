import { describe, expect, it, vi } from 'vitest';

import {
  isDeclaredFormIntervention,
  resolveToolInterventionPresentation,
} from './interventionPresentation';

vi.mock('./index', () => ({
  builtinTools: [
    {
      identifier: 'demo',
      manifest: { api: [{ interventionSurface: 'form', name: 'ask' }, { name: 'run' }] },
    },
  ],
}));

describe('resolveToolInterventionPresentation', () => {
  it('takes a call the tool answers on its own card out of the generic approvals', () => {
    expect(isDeclaredFormIntervention('demo', 'ask')).toBe(true);
    expect(resolveToolInterventionPresentation('demo', 'ask')).toEqual({
      interactionKind: 'tool_approval',
      surface: 'form',
    });
  });

  it('leaves every other call as it is', () => {
    expect(isDeclaredFormIntervention('demo', 'run')).toBe(false);
    expect(isDeclaredFormIntervention('demo')).toBe(false);
    expect(resolveToolInterventionPresentation('demo', 'run').surface).toBe('binary');
    expect(resolveToolInterventionPresentation('lobe-creds', 'requestCredsInput').surface).toBe(
      'form',
    );
    expect(resolveToolInterventionPresentation('builtin-vaults', 'requestCredsInput').surface).toBe(
      'form',
    );
    expect(
      resolveToolInterventionPresentation('builtin-vaults', 'authorizeDeviceCredential').surface,
    ).toBe('form');
  });
});
