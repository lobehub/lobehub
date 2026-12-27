import { useClientDataSWR } from '@/libs/swr';
import { usageService } from '@/services/usage';

/** The lifetime figures on an agent's profile; the server caches them for five minutes. */
export const useAgentProfileStats = (agentId: string) =>
  useClientDataSWR(agentId ? ['agentProfileStats', agentId] : null, () =>
    usageService.getAgentProfileStats(agentId),
  );
