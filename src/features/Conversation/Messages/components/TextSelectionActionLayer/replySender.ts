import { DEFAULT_INBOX_TITLE } from '@lobechat/const';

import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';

export const getReplySenderName = (role: string | undefined, agentId: string | undefined) => {
  if (role === 'user') return userProfileSelectors.nickName(useUserStore.getState()) || 'User';

  const meta = agentId ? agentSelectors.getAgentMetaById(agentId)(useAgentStore.getState()) : {};
  return meta.title || DEFAULT_INBOX_TITLE;
};
