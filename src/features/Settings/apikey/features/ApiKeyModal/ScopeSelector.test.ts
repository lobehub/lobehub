import { describe, expect, it } from 'vitest';

import { fromStoredScopes, toggleScopeSelection, toStoredScopes } from './ScopeSelector';

const sorted = (scopes: string[]) => [...scopes].sort();

describe('toggleScopeSelection', () => {
  it('adds the agent write and read scopes a credential write cannot work without', () => {
    expect(sorted(toggleScopeSelection([], 'agent:credential:write', true))).toEqual([
      'agent:credential:write',
      'agent:read',
      'agent:write',
    ]);
  });

  it('drops the credential write when the agent write or read it relies on is removed', () => {
    const granted = toggleScopeSelection(['chat:read'], 'agent:credential:write', true);

    expect(sorted(toggleScopeSelection(granted, 'agent:write', false))).toEqual([
      'agent:read',
      'chat:read',
    ]);
    expect(toggleScopeSelection(granted, 'agent:read', false)).toEqual(['chat:read']);
  });

  it('treats agent transfer as an agent write that is dropped with it', () => {
    const granted = toggleScopeSelection([], 'agent:transfer', true);
    expect(sorted(granted)).toEqual(['agent:read', 'agent:transfer', 'agent:write']);
    expect(toggleScopeSelection(granted, 'agent:write', false)).toEqual(['agent:read']);
  });

  it('keeps write implying read, and a standalone scope standalone', () => {
    expect(sorted(toggleScopeSelection([], 'chat:write', true))).toEqual([
      'chat:read',
      'chat:write',
    ]);
    expect(toggleScopeSelection([], 'model:invoke', true)).toEqual(['model:invoke']);
    expect(toggleScopeSelection([], 'tool:invoke', true)).toEqual(['tool:invoke']);
    expect(toggleScopeSelection(['agent:read', 'agent:write'], 'agent:write', false)).toEqual([
      'agent:read',
    ]);
  });

  it('selects generation read together with generation write', () => {
    expect(sorted(toggleScopeSelection([], 'generation:write', true))).toEqual([
      'generation:read',
      'generation:write',
    ]);
  });

  it('selects oauth app and trash read together with their write', () => {
    expect(sorted(toggleScopeSelection([], 'oauth_app:write', true))).toEqual([
      'oauth_app:read',
      'oauth_app:write',
    ]);
    expect(sorted(toggleScopeSelection([], 'trash:write', true))).toEqual([
      'trash:read',
      'trash:write',
    ]);
  });

  it('offers share links as their own read/write pair', () => {
    expect(sorted(toggleScopeSelection(['chat:write'], 'share:write', true))).toEqual([
      'chat:write',
      'share:read',
      'share:write',
    ]);
    expect(toggleScopeSelection(['share:read', 'share:write'], 'share:write', false)).toEqual([
      'share:read',
    ]);
  });

  it('reads the widget before it may run or publish it, and drops the run with the read', () => {
    expect(sorted(toggleScopeSelection([], 'widget:publish', true))).toEqual([
      'widget:publish',
      'widget:read',
    ]);
    expect(toggleScopeSelection(['widget:publish', 'widget:read'], 'widget:read', false)).toEqual(
      [],
    );
    expect(toggleScopeSelection([], 'artifact:publish', true)).toEqual(['artifact:publish']);
  });

  it('selects document read together with document write', () => {
    expect(sorted(toggleScopeSelection([], 'document:write', true))).toEqual([
      'document:read',
      'document:write',
    ]);
  });
});

describe('device:operate', () => {
  it('pulls device:read in with it, and goes when device:read goes', () => {
    const granted = toggleScopeSelection([], 'device:operate', true);

    expect(sorted(granted)).toEqual(['device:operate', 'device:read']);
    expect(toggleScopeSelection(granted, 'device:read', false)).toEqual([]);
  });

  it('is stored beside `*` when ticked with full access, and only then', () => {
    expect(toStoredScopes(true, [])).toEqual(['*']);
    expect(toStoredScopes(true, ['device:read', 'device:operate', 'chat:read'])).toEqual([
      '*',
      'device:operate',
    ]);
    expect(toStoredScopes(false, ['device:read'])).toEqual(['device:read']);
  });

  it('reads a stored list back into the editor state', () => {
    expect(fromStoredScopes(null)).toEqual({ fullAccess: true, selected: [] });
    // device:read comes back with it, so turning full access off keeps a usable key
    const { fullAccess, selected } = fromStoredScopes(['*', 'device:operate']);
    expect(fullAccess).toBe(true);
    expect(sorted(selected)).toEqual(['device:operate', 'device:read']);
    expect(sorted(toStoredScopes(false, selected))).toEqual(['device:operate', 'device:read']);
    expect(fromStoredScopes(['device:read', 'chat:read'])).toEqual({
      fullAccess: false,
      selected: ['device:read', 'chat:read'],
    });
  });
});
