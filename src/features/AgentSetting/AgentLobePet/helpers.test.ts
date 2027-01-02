import { describe, expect, it } from 'vitest';

import { LOBE_PET_DOWNLOAD_URL, shouldShowLobePetCard } from './helpers';

describe('AgentLobePet helpers', () => {
  it('shows only when enableLobePet is true, outside team workspaces, with a non-empty agentId', () => {
    expect(shouldShowLobePetCard(false, false, 'agt_123')).toBe(false);
    expect(shouldShowLobePetCard(true, true, 'agt_123')).toBe(false);
    expect(shouldShowLobePetCard(true, false, '')).toBe(false);
    expect(shouldShowLobePetCard(true, false, undefined)).toBe(false);
    expect(shouldShowLobePetCard(true, false, 'agt_123')).toBe(true);
  });

  it('points the download CTA to the official LobePet releases page', () => {
    expect(LOBE_PET_DOWNLOAD_URL).toBe('https://github.com/lobehub/lobe-pet/releases');
  });
});
