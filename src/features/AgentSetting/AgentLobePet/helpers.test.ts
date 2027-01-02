import { describe, expect, it } from 'vitest';

import {
  LOBE_PET_DOWNLOAD_URL,
  mergeLobePetConfig,
  normalizeLobePetText,
  resolvePreferredLookKind,
  shouldShowLobePetCard,
} from './helpers';

describe('AgentLobePet helpers', () => {
  it('gates visibility on the enableLobePet feature flag and a non-empty agentId', () => {
    expect(shouldShowLobePetCard(false, 'agt_123')).toBe(false);
    expect(shouldShowLobePetCard(true, '')).toBe(false);
    expect(shouldShowLobePetCard(true, undefined)).toBe(false);
    expect(shouldShowLobePetCard(true, 'agt_123')).toBe(true);
  });

  it('normalizes trimmed text and clears blank input to undefined', () => {
    expect(normalizeLobePetText('  哈基米  ')).toBe('哈基米');
    expect(normalizeLobePetText('   ')).toBeUndefined();
    expect(normalizeLobePetText('')).toBeUndefined();
  });

  it('defaults preferredLookKind to auto and merges patches without losing sibling fields', () => {
    expect(resolvePreferredLookKind(undefined)).toBe('auto');
    expect(resolvePreferredLookKind({ preferredLookKind: 'studio' })).toBe('studio');

    const merged = mergeLobePetConfig(
      { displayName: '哈基米', enabled: true, preferredLookKind: 'studio' },
      { greeting: '随时陪你写代码' },
    );
    expect(merged).toEqual({
      displayName: '哈基米',
      enabled: true,
      greeting: '随时陪你写代码',
      preferredLookKind: 'studio',
    });
  });

  it('points the download CTA to the official LobePet releases page', () => {
    expect(LOBE_PET_DOWNLOAD_URL).toBe('https://github.com/lobehub/lobe-pet/releases');
  });
});
