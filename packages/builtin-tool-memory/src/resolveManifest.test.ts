import { describe, expect, it } from 'vitest';

import { MemoryManifest } from './manifest';
import { resolveMemoryManifest } from './resolveManifest';

describe('resolveMemoryManifest', () => {
  it('keeps the static manifest in agent mode and without a tool mode', () => {
    expect(resolveMemoryManifest({ toolMode: 'agent' })).toBe(MemoryManifest);
    expect(resolveMemoryManifest({})).toBe(MemoryManifest);
  });

  it('routes self-configuration nowhere chat mode cannot reach', () => {
    const manifest = resolveMemoryManifest({ toolMode: 'chat' })!;

    expect(manifest.systemRole).not.toContain('activateTools');
    expect(manifest.systemRole).not.toContain('lobe-agent-management');
    expect(manifest.systemRole).not.toContain('updatePrompt');
    expect(manifest.api).toBe(MemoryManifest.api);
  });

  it('does not route to the activator in custom mode', () => {
    const manifest = resolveMemoryManifest({ toolMode: 'custom' })!;

    expect(manifest.systemRole).not.toContain('activateTools');
    expect(manifest.api).toBe(MemoryManifest.api);
  });
});
