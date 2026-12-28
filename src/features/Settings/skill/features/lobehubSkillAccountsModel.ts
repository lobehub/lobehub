import type { LobehubSkillAccount } from '@lobechat/types';

import type { LobehubSkillServer } from '@/store/tool/slices/lobehubSkillStore/types';

/**
 * The accounts of a built-in app that can be managed here, if known. A borrowed
 * connection is its owner's to manage, from their personal space.
 */
export const getManageableAccounts = (
  server: Pick<LobehubSkillServer, 'accounts' | 'isConnected' | 'reference'> | undefined,
): LobehubSkillAccount[] | undefined =>
  server?.isConnected && !server.reference && server.accounts?.length ? server.accounts : undefined;

/** An app with its one account looks as before where no more can be connected. */
export const shouldListAccounts = (
  accounts: LobehubSkillAccount[] | undefined,
  canAdd: boolean,
): accounts is LobehubSkillAccount[] => !!accounts && (canAdd || accounts.length > 1);
