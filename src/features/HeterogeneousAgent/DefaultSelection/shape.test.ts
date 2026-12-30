import { describe, expect, it } from 'vitest';

import { resolveDefaultSelectionShape } from './shape';

describe('resolveDefaultSelectionShape', () => {
  it('offers model and reasoning for Claude Code', () => {
    const shape = resolveDefaultSelectionShape({ type: 'claude-code' });

    expect(shape.kind).toBe('menu');
    expect(shape.kind === 'menu' && !!shape.capability.model).toBe(true);
    expect(shape.kind === 'menu' && !!shape.capability.effort).toBe(true);
  });

  it('opens the catalog picker directly for a model-only runtime', () => {
    expect(resolveDefaultSelectionShape({ type: 'cursor' }).kind).toBe('catalog');
  });

  it('offers only the mode for Amp', () => {
    const shape = resolveDefaultSelectionShape({ type: 'amp' });

    expect(shape.kind === 'menu' && Object.keys(shape.capability)).toEqual(['mode']);
  });

  it('leaves the model to the API binding under API auth', () => {
    const shape = resolveDefaultSelectionShape({
      apiConfig: { model: 'claude-opus', providerId: 'anthropic' },
      authMode: 'api',
      type: 'claude-code',
    });

    expect(shape.kind).toBe('menu');
    expect(shape.kind === 'menu' && shape.capability.model).toBeUndefined();
    expect(shape.kind === 'menu' && !!shape.capability.effort).toBe(true);
  });

  it('shows nothing for a model-only runtime under API auth', () => {
    expect(
      resolveDefaultSelectionShape({
        apiConfig: { model: 'm', providerId: 'p' },
        authMode: 'api',
        type: 'cursor',
      }).kind,
    ).toBe('none');
  });

  it('shows nothing for an external agent', () => {
    expect(resolveDefaultSelectionShape({ type: 'openclaw' }).kind).toBe('none');
  });
});
