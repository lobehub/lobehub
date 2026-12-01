import type { LobeChatDatabase } from '@lobechat/database';
import type { OwnerChannelReportResult } from '@lobechat/types';

import {
  createOwnerChannelReportHook as createReportHook,
  OWNER_CHANNEL_INSTRUCTION as OWNER_INSTRUCTION,
  reportRunToOwnerChannel as reportRun,
} from '@/server/services/agentIdentity/ownerChannel';
import type { AgentHook } from '@/server/services/agentRuntime/hooks/types';

/** Told to an inbox-woken run whose answer is reported to its owner. Empty when nothing is. */
export const OWNER_CHANNEL_INSTRUCTION: string = OWNER_INSTRUCTION;

/** Reports what an inbox-woken run concluded to the account owner. */
export const reportRunToOwnerChannel = (
  db: LobeChatDatabase,
  params: { accountId: string; operationId: string },
): Promise<OwnerChannelReportResult> => reportRun(db, params);

/** The completion hook an inbox-woken run carries; none when nothing is reported. */
export const createOwnerChannelReportHook = (
  db: LobeChatDatabase,
  accountId: string,
): AgentHook | undefined => createReportHook(db, accountId);
