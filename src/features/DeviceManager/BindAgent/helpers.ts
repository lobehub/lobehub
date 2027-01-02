import { BUILTIN_AGENT_SLUGS } from '@lobechat/builtin-agents';
import { AGENT_CHAT_URL } from '@lobechat/const';
import type { DeviceVisibility, SidebarAgentItem } from '@lobechat/types';

import type { ExecutionScope } from '@/features/HeterogeneousAgent/ExecutionEnvironment/executionScope';

/**
 * Eligible agents that can bind to a device from a device-side picker:
 * drops chat groups, the internal profile-copilot (`agent-builder`), duplicates,
 * and any ids already bound to the target device.
 */
export const selectBindableAgents = (
  items: readonly SidebarAgentItem[],
  excludeIds?: ReadonlySet<string>,
): SidebarAgentItem[] => {
  const seen = new Set<string>();
  const result: SidebarAgentItem[] = [];

  for (const item of items) {
    if (item.type !== 'agent') continue;
    if (item.slug === BUILTIN_AGENT_SLUGS.agentBuilder) continue;
    if (excludeIds?.has(item.id)) continue;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(item);
  }

  return result;
};

/**
 * Where to take the user right after binding an existing agent to a device:
 * - External CLI runtimes (`claude-code`, `codex`, …) open on `/agent/:id/environment`
 *   so the CLI availability probe and install instructions run on the target machine.
 * - Regular LobeHub agents open directly on their conversation `/agent/:id`.
 */
export const resolvePostBindAgentUrl = (
  agent: Pick<SidebarAgentItem, 'heterogeneousType' | 'id'>,
): string =>
  agent.heterogeneousType ? `/agent/${agent.id}/environment` : AGENT_CHAT_URL(agent.id);

/**
 * Workspace pool visibility for a managed cloud device created from an agent
 * surface: a manager configuring a published workspace agent writes the shared
 * default (`agents.agencyConfig`), which uses a `public` workspace device;
 * private agents, member-only personal overrides, and a manager's own (`self`)
 * pick use `private`.
 */
export const resolveAgentManagedDeviceVisibility = ({
  agentVisibility,
  canManageAgent,
  isWorkspaceAgent,
  scope,
}: {
  agentVisibility?: 'private' | 'public' | null;
  canManageAgent: boolean;
  isWorkspaceAgent: boolean;
  scope?: ExecutionScope;
}): DeviceVisibility | undefined => {
  if (!isWorkspaceAgent) return undefined;
  if (scope === 'self') return 'private';
  return canManageAgent && agentVisibility !== 'private' ? 'public' : 'private';
};
