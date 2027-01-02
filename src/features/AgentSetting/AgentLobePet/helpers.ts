export const LOBE_PET_DOWNLOAD_URL = 'https://github.com/lobehub/lobe-pet/releases';

/**
 * LobePet is a personal desktop companion, so the guide card only renders in the user's
 * personal space when the `lobe_pet` runtime feature flag is enabled for them.
 */
export const shouldShowLobePetCard = (
  enableLobePet: boolean,
  hasActiveWorkspace: boolean,
  agentId: string | undefined,
): boolean => enableLobePet && !hasActiveWorkspace && Boolean(agentId);
