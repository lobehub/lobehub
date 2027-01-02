import type { AgentLobePetChatConfig, LobePetLookKind } from '@lobechat/types';

export type LobePetConfig = NonNullable<AgentLobePetChatConfig['lobePet']>;

export const LOBE_PET_DOWNLOAD_URL = 'https://github.com/lobehub/lobe-pet/releases';

export const normalizeLobePetText = (value: string): string | undefined => {
  const trimmed = value.trim();
  return trimmed || undefined;
};

export const resolvePreferredLookKind = (config?: LobePetConfig): LobePetLookKind =>
  config?.preferredLookKind ?? 'auto';

export const mergeLobePetConfig = (
  current: LobePetConfig | undefined,
  patch: Partial<LobePetConfig>,
): LobePetConfig => ({
  ...current,
  ...patch,
});

export const shouldShowLobePetCard = (
  enableLobePet: boolean,
  agentId: string | undefined,
): boolean => enableLobePet && Boolean(agentId);
