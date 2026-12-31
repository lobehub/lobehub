import { describe, expect, it } from 'vitest';

import {
  builtinToolIdentifierCandidates,
  getActivePluginIds,
  getAutoPluginIds,
  getConnectorMode,
  getDisabledPluginIds,
  getLibrarySkillMode,
  getOptedInPluginIds,
  getPinnedPluginIds,
  getPluginMode,
  normalizeBuiltinToolIdentifier,
  normalizeBuiltinToolIdentifiers,
  normalizeBuiltinToolKey,
  parsePluginEntry,
  shouldEnableConnectorOnConnect,
  upsertConnectorEnabled,
  upsertPluginMode,
} from './pluginConfig';

describe('parsePluginEntry', () => {
  it('resolves a legacy string entry as pinned', () => {
    expect(parsePluginEntry('web-search')).toEqual({ identifier: 'web-search', mode: 'pinned' });
  });

  it('resolves an object entry with no mode as pinned', () => {
    expect(parsePluginEntry({ identifier: 'web-search' })).toEqual({
      identifier: 'web-search',
      mode: 'pinned',
    });
  });

  it('resolves an object entry with an explicit mode', () => {
    expect(parsePluginEntry({ identifier: 'web-search', mode: 'auto' })).toEqual({
      identifier: 'web-search',
      mode: 'auto',
    });
    expect(parsePluginEntry({ identifier: 'web-search', mode: 'disabled' })).toEqual({
      identifier: 'web-search',
      mode: 'disabled',
    });
    expect(parsePluginEntry({ identifier: 'web-search', mode: 'pinned' })).toEqual({
      identifier: 'web-search',
      mode: 'pinned',
    });
  });
});

describe('getPluginMode', () => {
  it('returns auto when plugins is undefined', () => {
    expect(getPluginMode(undefined, 'web-search')).toBe('auto');
  });

  it('returns auto when the identifier is not present', () => {
    expect(getPluginMode(['a', 'b'], 'web-search')).toBe('auto');
  });

  it('returns pinned for a legacy string entry', () => {
    expect(getPluginMode(['web-search'], 'web-search')).toBe('pinned');
  });

  it('returns the explicit mode for an object entry', () => {
    expect(getPluginMode([{ identifier: 'web-search', mode: 'disabled' }], 'web-search')).toBe(
      'disabled',
    );
  });

  it('resolves correctly within a mixed-shape array', () => {
    const plugins = [
      'legacy-a',
      { identifier: 'disabled-b', mode: 'disabled' as const },
      { identifier: 'pinned-c', mode: 'pinned' as const },
    ];

    expect(getPluginMode(plugins, 'legacy-a')).toBe('pinned');
    expect(getPluginMode(plugins, 'disabled-b')).toBe('disabled');
    expect(getPluginMode(plugins, 'pinned-c')).toBe('pinned');
    expect(getPluginMode(plugins, 'not-there')).toBe('auto');
  });
});

describe('getPinnedPluginIds / getDisabledPluginIds / getActivePluginIds', () => {
  const plugins = [
    'legacy-a',
    { identifier: 'disabled-b', mode: 'disabled' as const },
    { identifier: 'pinned-c', mode: 'pinned' as const },
    { identifier: 'auto-d', mode: 'auto' as const },
  ];

  it('collects pinned identifiers, including legacy strings and mode-less objects', () => {
    expect(getPinnedPluginIds(plugins)).toEqual(['legacy-a', 'pinned-c']);
  });

  it('collects disabled identifiers', () => {
    expect(getDisabledPluginIds(plugins)).toEqual(['disabled-b']);
  });

  it('getActivePluginIds mirrors getPinnedPluginIds', () => {
    expect(getActivePluginIds(plugins)).toEqual(getPinnedPluginIds(plugins));
  });

  it('returns an empty array for undefined input', () => {
    expect(getPinnedPluginIds(undefined)).toEqual([]);
    expect(getDisabledPluginIds(undefined)).toEqual([]);
    expect(getActivePluginIds(undefined)).toEqual([]);
  });
});

describe('upsertPluginMode', () => {
  it('appends a new object entry when the identifier is absent', () => {
    expect(upsertPluginMode(['a'], 'b', 'disabled')).toEqual([
      'a',
      { identifier: 'b', mode: 'disabled' },
    ]);
  });

  it('updates an existing object entry in place, preserving other fields', () => {
    const plugins = [{ identifier: 'a', mode: 'pinned' as const, extra: 'keep-me' } as any];

    expect(upsertPluginMode(plugins, 'a', 'disabled')).toEqual([
      { identifier: 'a', mode: 'disabled', extra: 'keep-me' },
    ]);
  });

  it('upgrades a touched legacy string entry to an object, leaving others as strings', () => {
    const plugins = ['a', 'b', 'c'];

    expect(upsertPluginMode(plugins, 'b', 'disabled')).toEqual([
      'a',
      { identifier: 'b', mode: 'disabled' },
      'c',
    ]);
  });

  it('never mutates the input array', () => {
    const plugins = ['a', 'b'];
    const result = upsertPluginMode(plugins, 'a', 'disabled');

    expect(plugins).toEqual(['a', 'b']);
    expect(result).not.toBe(plugins);
  });

  it('handles undefined input by creating a new array', () => {
    expect(upsertPluginMode(undefined, 'a', 'pinned')).toEqual([
      { identifier: 'a', mode: 'pinned' },
    ]);
  });

  it('removes the entry (legacy string or object) when set to auto, instead of persisting it', () => {
    expect(upsertPluginMode(['a', 'b'], 'a', 'auto')).toEqual(['b']);
    expect(
      upsertPluginMode([{ identifier: 'a', mode: 'disabled' as const }, 'b'], 'a', 'auto'),
    ).toEqual(['b']);
  });

  it('is a no-op when setting auto on an identifier that is already absent', () => {
    expect(upsertPluginMode(['a'], 'not-there', 'auto')).toEqual(['a']);
  });
});

describe('library skills', () => {
  it('resolves a library skill the agent has no entry for as disabled', () => {
    expect(getLibrarySkillMode(undefined, 'excalidraw')).toBe('disabled');
    expect(getLibrarySkillMode(['other'], 'excalidraw')).toBe('disabled');
  });

  it('resolves the explicit mode of a library skill the agent has an entry for', () => {
    expect(getLibrarySkillMode(['excalidraw'], 'excalidraw')).toBe('auto');
    expect(getLibrarySkillMode([{ identifier: 'excalidraw', mode: 'auto' }], 'excalidraw')).toBe(
      'auto',
    );
  });

  it('collects only explicit auto entries', () => {
    expect(getAutoPluginIds(['a', { identifier: 'b', mode: 'auto' }, { identifier: 'c' }])).toEqual(
      ['b'],
    );
  });

  it('persists auto and removes disabled when disabled is the implicit mode', () => {
    expect(upsertPluginMode(['a'], 'skill', 'auto', 'disabled')).toEqual([
      'a',
      { identifier: 'skill', mode: 'auto' },
    ]);
    expect(
      upsertPluginMode(
        [{ identifier: 'skill', mode: 'auto' }, 'a'],
        'skill',
        'disabled',
        'disabled',
      ),
    ).toEqual(['a']);
  });
});

describe('connectors', () => {
  it('only enrolls a newly connected tool for an exact toolset without a saved choice', () => {
    expect(shouldEnableConnectorOnConnect([], 'notion')).toBe(false);
    const custom = { toolMode: 'custom' } as const;
    expect(shouldEnableConnectorOnConnect([], 'notion', custom)).toBe(true);
    expect(
      shouldEnableConnectorOnConnect(
        [{ identifier: 'notion', mode: 'disabled' }],
        'notion',
        custom,
      ),
    ).toBe(false);
  });

  it('defaults a connected tool to on demand in Agent mode and preserves custom toolsets', () => {
    expect(getConnectorMode(undefined, 'gmail')).toBe('auto');
    expect(getConnectorMode(undefined, 'gmail', { toolMode: 'custom' })).toBe('disabled');
    expect(getConnectorMode(['other'], 'gmail')).toBe('auto');
  });

  it('keeps a user-defined MCP off until the agent turns it on', () => {
    expect(getConnectorMode(undefined, 'my-mcp', undefined, true)).toBe('disabled');
    expect(getConnectorMode(['other'], 'my-mcp', { toolMode: 'agent' }, true)).toBe('disabled');
    expect(
      getConnectorMode([{ identifier: 'my-mcp', mode: 'auto' }], 'my-mcp', undefined, true),
    ).toBe('auto');
    expect(
      getConnectorMode([{ identifier: 'my-mcp', mode: 'disabled' }], 'my-mcp', undefined, true),
    ).toBe('disabled');
  });

  it('reads an explicit auto entry as on and a disabled entry as off', () => {
    expect(getConnectorMode([{ identifier: 'gmail', mode: 'auto' }], 'gmail')).toBe('auto');
    expect(getConnectorMode([{ identifier: 'gmail', mode: 'disabled' }], 'gmail')).toBe('disabled');
  });

  it('reads an entry pinned before connectors became two-state as on', () => {
    expect(getConnectorMode(['gmail'], 'gmail')).toBe('auto');
    expect(getConnectorMode([{ identifier: 'gmail', mode: 'pinned' }], 'gmail')).toBe('auto');
  });

  it('collects every identifier that is not disabled as opted in', () => {
    expect(
      getOptedInPluginIds([
        'a',
        { identifier: 'b', mode: 'auto' },
        { identifier: 'c', mode: 'disabled' },
        { identifier: 'd', mode: 'pinned' },
      ]),
    ).toEqual(['a', 'b', 'd']);
    expect(getOptedInPluginIds(undefined)).toEqual([]);
  });

  it('turns a connector on with an explicit auto entry and off with a disabled one', () => {
    expect(upsertConnectorEnabled(['a'], 'gmail', true)).toEqual([
      'a',
      { identifier: 'gmail', mode: 'auto' },
    ]);
    expect(upsertConnectorEnabled([{ identifier: 'gmail', mode: 'auto' }], 'gmail', false)).toEqual(
      [{ identifier: 'gmail', mode: 'disabled' }],
    );
  });

  it('rewrites a connector pinned before the two-state switch as auto when turned on again', () => {
    expect(upsertConnectorEnabled(['gmail'], 'gmail', true)).toEqual([
      { identifier: 'gmail', mode: 'auto' },
    ]);
  });
});

describe('renamed builtin tool identifiers', () => {
  it('normalizes the legacy skills id and leaves other ids alone', () => {
    expect(normalizeBuiltinToolIdentifier('lobe-skills')).toBe('builtin-skills');
    expect(normalizeBuiltinToolIdentifier('lobe-agent-database')).toBe('builtin-agent-database');
    expect(normalizeBuiltinToolIdentifier('lobe-app')).toBe('builtin-app');
    expect(normalizeBuiltinToolIdentifier('lobe-browser')).toBe('builtin-browser');
    expect(normalizeBuiltinToolIdentifier('lobe-browser-sign-in')).toBe('builtin-browser');
    expect(normalizeBuiltinToolIdentifier('lobe-goal')).toBe('lobe-goal');
    expect(normalizeBuiltinToolIdentifier('lobe-dashboard')).toBe('lobe-dashboard');
    expect(normalizeBuiltinToolIdentifier('lobe-user-interaction')).toBe('lobe-user-interaction');
    expect(normalizeBuiltinToolIdentifier('builtin-user-interaction')).toBe(
      'lobe-user-interaction',
    );
    expect(normalizeBuiltinToolIdentifier('constructor')).toBe('constructor');
  });

  it('reads a saved legacy entry as the current id', () => {
    const plugins = ['lobe-skills', { identifier: 'lobe-goal', mode: 'auto' as const }];

    expect(parsePluginEntry('lobe-skills')).toEqual({
      identifier: 'builtin-skills',
      mode: 'pinned',
    });
    expect(getActivePluginIds(plugins)).toEqual(['builtin-skills']);
    expect(getOptedInPluginIds(plugins)).toEqual(['builtin-skills', 'lobe-goal']);
    expect(getPluginMode(plugins, 'builtin-skills')).toBe('pinned');
    expect(getPluginMode(plugins, 'lobe-skills')).toBe('pinned');
  });

  it('rewrites a legacy entry under the current id when its mode changes', () => {
    expect(upsertPluginMode(['lobe-skills', 'lobe-task'], 'builtin-skills', 'disabled')).toEqual([
      { identifier: 'builtin-skills', mode: 'disabled' },
      'lobe-task',
    ]);
    expect(
      upsertPluginMode([{ identifier: 'lobe-skills', mode: 'disabled' }], 'builtin-skills', 'auto'),
    ).toEqual([]);
  });

  it('normalizes only the tool half of an allow-list key', () => {
    expect(normalizeBuiltinToolKey('lobe-calculator/calculate')).toBe(
      'builtin-calculator/calculate',
    );
    expect(normalizeBuiltinToolKey('lobe-task/lobe-calculator')).toBe('lobe-task/lobe-calculator');
    expect(normalizeBuiltinToolKey('no-separator')).toBe('no-separator');
  });

  it('merges ids that name one tool before and after its rename', () => {
    expect(
      normalizeBuiltinToolIdentifiers(['lobe-calculator', 'lobe-task', 'builtin-calculator']),
    ).toEqual(['builtin-calculator', 'lobe-task']);
  });

  it('lists every id a stored row may carry, current first', () => {
    const ids = ['builtin-calculator', 'lobe-calculator'];
    expect(builtinToolIdentifierCandidates('builtin-calculator')).toEqual(ids);
    expect(builtinToolIdentifierCandidates('lobe-calculator')).toEqual(ids);
    expect(builtinToolIdentifierCandidates('gmail')).toEqual(['gmail']);
  });
});
