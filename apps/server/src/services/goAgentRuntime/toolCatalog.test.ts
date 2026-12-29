import { builtinTools } from '@lobechat/builtin-tools';
import { describe, expect, it } from 'vitest';

import { inlineManifest, toolCatalog } from './toolCatalog';

describe('tool catalog', () => {
  it('holds every built-in manifest unchanged', () => {
    const catalog = JSON.parse(toolCatalog().json);
    expect(Object.keys(catalog)).toHaveLength(builtinTools.length);
    for (const { identifier, manifest } of builtinTools)
      expect(JSON.stringify(catalog[identifier])).toBe(JSON.stringify(manifest));
  });

  it('sends a manifest only when it differs from the catalog', () => {
    const { identifier, manifest } = builtinTools[0];
    expect(inlineManifest(manifest)).toBe('');
    const changed = { ...manifest, systemRole: 'only for this turn' };
    expect(JSON.parse(inlineManifest(changed))).toMatchObject({
      identifier,
      systemRole: 'only for this turn',
    });
    expect(JSON.parse(inlineManifest({ identifier: 'my-mcp' }))).toEqual({ identifier: 'my-mcp' });
  });
});
