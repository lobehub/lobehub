import type { BuiltinManifestResolver, BuiltinToolManifest } from '@lobechat/types';

import { MemoryManifest } from './manifest';
import { createSystemPrompt } from './systemRole';

const chatModeManifest: BuiltinToolManifest = {
  ...MemoryManifest,
  systemRole: createSystemPrompt('chat'),
};

const customModeManifest: BuiltinToolManifest = {
  ...MemoryManifest,
  systemRole: createSystemPrompt('custom'),
};

/**
 * Context-aware manifest for the memory tool.
 *
 * The role routes agent self-configuration ("you are my copywriting assistant")
 * to lobe-agent-management, activated through lobe-activator when needed. Only
 * agent mode can activate tools: chat mode runs a fixed whitelist without
 * either tool, and custom mode runs exactly the pinned tools. Outside agent
 * mode the role stops pointing at the activator, and in chat mode it sends the
 * user to the agent's settings instead.
 */
export const resolveMemoryManifest: BuiltinManifestResolver = ({ toolMode }) => {
  if (toolMode === 'chat') return chatModeManifest;
  if (toolMode === 'custom') return customModeManifest;
  return MemoryManifest;
};
