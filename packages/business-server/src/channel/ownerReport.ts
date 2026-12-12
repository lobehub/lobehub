import type { LobeChatDatabase } from '@lobechat/database';
import type { OwnerChannelReportResult } from '@lobechat/types';

import type { AgentHook } from '@/server/services/agentRuntime/hooks/types';

/** Told to an inbox-woken run whose answer is reported to its owner. Empty when nothing is. */
export const OWNER_CHANNEL_INSTRUCTION: string = '';

/**
 * Reports what an inbox-woken run concluded to the account owner. The default has nowhere to
 * report to.
 */
export const reportRunToOwnerChannel = async (
  _db: LobeChatDatabase,
  _params: { accountId: string; operationId: string },
): Promise<OwnerChannelReportResult> => 'no-channel';

/** The completion hook an inbox-woken run carries; none when nothing is reported. */
export const createOwnerChannelReportHook = (
  _db: LobeChatDatabase,
  _accountId: string,
): AgentHook | undefined => undefined;
