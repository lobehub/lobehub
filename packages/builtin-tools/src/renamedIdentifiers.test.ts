import { resolveShareToolGrants } from '@lobechat/const';
import { normalizeBuiltinToolIdentifier } from '@lobechat/types';
import { describe, expect, it } from 'vitest';

import { builtinTools, resolveUninstalledBuiltinTools } from './index';

const registered = new Set(builtinTools.map((tool) => tool.identifier));
const LEGACY_IDS = [
  'lobe-acceptance-evidence',
  'lobe-agent-builder',
  'lobe-attachments',
  'lobe-brief',
  'lobe-calculator',
  'lobe-goal-report',
  'lobe-goal-supervisor',
  'lobe-group-agent-builder',
  'lobe-group-management',
  'lobe-knowledge-base',
  'lobe-mcp-events',
  'lobe-page-agent',
  'lobe-self-feedback-intent',
  'lobe-skill-maintainer',
  'lobe-skill-store',
  'lobe-user-memory',
  'lobe-verify',
  'lobe-video-generation',
  'lobe-webhook',
  'lobe-webhook-delivery',
  'lobe-work',
];

describe('renamed builtin tools', () => {
  it.each(LEGACY_IDS)('resolves %s to a registered tool and retires the old id', (legacy) => {
    expect(registered.has(legacy)).toBe(false);
    expect(registered.has(normalizeBuiltinToolIdentifier(legacy))).toBe(true);
  });

  it('never registers a tool under an id the rename map retires', () => {
    for (const id of registered) expect(normalizeBuiltinToolIdentifier(id)).toBe(id);
  });

  it('keeps every model-visible tool name under the 64 character provider limit', () => {
    for (const legacy of LEGACY_IDS) {
      const id = normalizeBuiltinToolIdentifier(legacy);
      const manifest = builtinTools.find((tool) => tool.identifier === id)!.manifest;
      for (const api of manifest.api) expect(`${id}____${api.name}`.length).toBeLessThan(64);
    }
  });

  it('keeps a tool uninstalled when the list was saved under its old id', () => {
    expect(
      resolveUninstalledBuiltinTools({ uninstalledBuiltinTools: ['lobe-calculator'] }),
    ).toEqual(['builtin-calculator']);
  });

  it('honors a share grant saved under the old id', () => {
    expect(
      resolveShareToolGrants([{ apis: ['calculate'], identifier: 'lobe-calculator' }]).get(
        'builtin-calculator',
      ),
    ).toEqual(new Set(['calculate']));
  });
});
