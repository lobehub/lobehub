import type { spawnAgent } from '@lobechat/heterogeneous-agents/spawn';

import type { ResolvedPrompt } from './prompt';

type SpawnOptions = Parameters<typeof spawnAgent>[0];

/**
 * The run settings the dispatch envelope carried, as spawn options for the
 * agent they belong to: Claude Code's permission mode, permission denials and
 * appended system prompt, and the Codex Plan switch (collaboration mode).
 */
export const dispatchedModeSpawnOptions = (
  agentType: string,
  resolved: Pick<
    ResolvedPrompt,
    'collaborationMode' | 'denyToolPermissions' | 'permissionMode' | 'systemPrompt'
  >,
): Pick<
  SpawnOptions,
  'collaborationMode' | 'denyToolPermissions' | 'permissionMode' | 'systemPrompt'
> => ({
  ...(agentType === 'claude-code' && resolved.denyToolPermissions && { denyToolPermissions: true }),
  ...(agentType === 'claude-code' &&
    resolved.permissionMode && { permissionMode: resolved.permissionMode }),
  ...(agentType === 'claude-code' &&
    resolved.systemPrompt && { systemPrompt: resolved.systemPrompt }),
  ...(agentType === 'codex' &&
    resolved.collaborationMode && { collaborationMode: resolved.collaborationMode }),
});
