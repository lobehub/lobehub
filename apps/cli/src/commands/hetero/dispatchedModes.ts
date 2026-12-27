import type { spawnAgent } from '@lobechat/heterogeneous-agents/spawn';

import type { ResolvedPrompt } from './prompt';

type SpawnOptions = Parameters<typeof spawnAgent>[0];

/**
 * The run settings the dispatch envelope carried, as spawn options for the
 * agent they belong to: Claude Code's permission mode, permission denials and
 * appended system prompt, the Codex Plan switch (collaboration mode), and
 * whether the run loads the `lh` guide as a skill.
 */
export const dispatchedModeSpawnOptions = (
  agentType: string,
  resolved: Pick<
    ResolvedPrompt,
    | 'collaborationMode'
    | 'denyToolPermissions'
    | 'handTools'
    | 'permissionMode'
    | 'runtimePrompt'
    | 'systemPrompt'
  >,
): Pick<
  SpawnOptions,
  'collaborationMode' | 'denyToolPermissions' | 'lobeHubCli' | 'permissionMode' | 'systemPrompt'
> => ({
  ...(agentType === 'claude-code' && resolved.denyToolPermissions && { denyToolPermissions: true }),
  ...(agentType === 'claude-code' &&
    resolved.permissionMode && { permissionMode: resolved.permissionMode }),
  ...(agentType === 'claude-code' &&
    resolved.systemPrompt && { systemPrompt: resolved.systemPrompt }),
  ...(agentType === 'codex' &&
    resolved.collaborationMode && { collaborationMode: resolved.collaborationMode }),
  ...((resolved.runtimePrompt === 'none' || !!resolved.handTools) && { lobeHubCli: false }),
});
