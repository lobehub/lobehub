import {
  getHeterogeneousAgentConfig,
  HETEROGENEOUS_AGENT_CONFIGS,
  isExternalAgentType,
  isLocalRuntimeHeterogeneousType,
  LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS,
} from '@lobechat/heterogeneous-agents';
import { getHeterogeneousAgentAvatar } from '@lobechat/heterogeneous-agents/connectAgent';
import type { IconType } from '@lobehub/icons';
import {
  Amp,
  Antigravity,
  ClaudeCode,
  CodeBuddy,
  Codex,
  Cursor,
  DeepSeek,
  Devin,
  GithubCopilot,
  Grok,
  Kimi,
  OpenCode,
  Pi,
  Qoder,
  Trae,
} from '@lobehub/icons';

import { DROID_AVATAR_URL, DroidIcon } from './DroidIcon';
import { ExternalAgentIcon } from './ExternalAgentIcon';

export {
  DROID_AVATAR_URL,
  DroidIcon,
  ExternalAgentIcon,
  isExternalAgentType,
  isLocalRuntimeHeterogeneousType,
};

export type HeterogeneousAgentClientConfig = (typeof HETEROGENEOUS_AGENT_CONFIGS)[number] & {
  avatar: string;
  icon: IconType;
};

export type LocalRuntimeHeterogeneousAgentClientConfig =
  (typeof LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS)[number] & {
    avatar: string;
    icon: IconType;
  };

const heterogeneousAgentIcons = {
  'antigravity': Antigravity,
  'amp': Amp,
  'claude-code': ClaudeCode,
  'codebuddy': CodeBuddy,
  'codex': Codex,
  'copilot': GithubCopilot,
  'cursor': Cursor,
  'droid': DroidIcon,
  'devin': Devin,
  'grok-build': Grok,
  'kimi-code': Kimi,
  'opencode': OpenCode,
  'pi': Pi,
  'qoder': Qoder,
  'trae': Trae,
} as const satisfies Record<HeterogeneousAgentClientConfig['type'], IconType>;

export const HETEROGENEOUS_AGENT_CLIENT_CONFIGS = HETEROGENEOUS_AGENT_CONFIGS.map((config) => ({
  ...config,
  avatar: getHeterogeneousAgentAvatar(config.iconId),
  icon: heterogeneousAgentIcons[config.type],
})) as readonly HeterogeneousAgentClientConfig[];

export const LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CLIENT_CONFIGS =
  LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS.map((config) => ({
    ...config,
    avatar: getHeterogeneousAgentAvatar(config.iconId),
    icon: DeepSeek,
  })) as readonly LocalRuntimeHeterogeneousAgentClientConfig[];

export const getHeterogeneousAgentClientConfig = (type: string) => {
  const config = getHeterogeneousAgentConfig(type);

  if (!config) {
    return LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CLIENT_CONFIGS.find((item) => item.type === type);
  }

  return {
    ...config,
    avatar: getHeterogeneousAgentAvatar(config.iconId),
    icon: heterogeneousAgentIcons[config.type as keyof typeof heterogeneousAgentIcons],
  } satisfies HeterogeneousAgentClientConfig;
};
