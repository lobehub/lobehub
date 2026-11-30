import type { LocalHeterogeneousAgentType } from '@lobechat/heterogeneous-agents';
import { HETEROGENEOUS_AGENT_CONFIGS } from '@lobechat/heterogeneous-agents';
import {
  Amp,
  Antigravity,
  ClaudeCode,
  CodeBuddy,
  Codex,
  Cursor,
  Devin,
  GithubCopilot,
  Grok,
  Kimi,
  OpenCode,
  Pi,
  Qoder,
  Trae,
} from '@lobehub/icons';

import { DroidIcon } from '@/features/HeterogeneousAgent/clientConfig';

import {
  type HeterogeneousAgentGuideConfig,
  SUPPORTED_HETEROGENEOUS_AGENT_TYPES,
  type SupportedHeterogeneousAgentType,
} from './types';

const GUIDE_PRESENTATION_CONFIG = {
  'antigravity': {
    icon: Antigravity,
    translationPrefix: 'antigravityInstallGuide',
  },
  'amp': {
    icon: Amp,
    translationPrefix: 'ampInstallGuide',
  },
  'claude-code': {
    icon: ClaudeCode,
    translationPrefix: 'claudeCodeInstallGuide',
  },
  'codebuddy': {
    icon: CodeBuddy,
    translationPrefix: 'codeBuddyInstallGuide',
  },
  'codex': {
    icon: Codex,
    translationPrefix: 'codexInstallGuide',
  },
  'copilot': {
    icon: GithubCopilot,
    translationPrefix: 'copilotInstallGuide',
  },
  'cursor': {
    icon: Cursor,
    translationPrefix: 'cursorInstallGuide',
  },
  'droid': {
    icon: DroidIcon,
    translationPrefix: 'droidInstallGuide',
  },
  'devin': {
    icon: Devin,
    translationPrefix: 'devinInstallGuide',
  },
  'grok-build': {
    icon: Grok,
    translationPrefix: 'grokBuildInstallGuide',
  },
  'kimi-code': {
    icon: Kimi,
    translationPrefix: 'kimiCodeInstallGuide',
  },
  'opencode': {
    icon: OpenCode,
    translationPrefix: 'opencodeInstallGuide',
  },
  'pi': {
    icon: Pi,
    translationPrefix: 'piInstallGuide',
  },
  'qoder': {
    icon: Qoder,
    translationPrefix: 'qoderInstallGuide',
  },
  'trae': {
    icon: Trae,
    translationPrefix: 'traeInstallGuide',
  },
} as const satisfies Record<
  LocalHeterogeneousAgentType,
  Pick<HeterogeneousAgentGuideConfig, 'icon' | 'translationPrefix'>
>;

const createGuideConfig = () => {
  const configs = {} as Record<SupportedHeterogeneousAgentType, HeterogeneousAgentGuideConfig>;

  for (const descriptor of HETEROGENEOUS_AGENT_CONFIGS) {
    configs[descriptor.type] = {
      docsUrl: descriptor.install.docsUrl,
      installCommands: descriptor.install.commands,
      signInCommand: descriptor.auth.signInCommand,
      title: descriptor.title,
      ...GUIDE_PRESENTATION_CONFIG[descriptor.type],
    };
  }

  return configs;
};

export const HETEROGENEOUS_AGENT_GUIDE_CONFIG = createGuideConfig();

export const isSupportedHeterogeneousAgentType = (
  value?: string,
): value is SupportedHeterogeneousAgentType =>
  !!value && SUPPORTED_HETEROGENEOUS_AGENT_TYPES.includes(value as SupportedHeterogeneousAgentType);

export const resolveHeterogeneousAgentGuideConfig = (options: {
  agentType?: string;
  errorAgentType?: string;
}) => {
  const resolvedAgentType = isSupportedHeterogeneousAgentType(options.errorAgentType)
    ? options.errorAgentType
    : isSupportedHeterogeneousAgentType(options.agentType)
      ? options.agentType
      : 'codex';

  return HETEROGENEOUS_AGENT_GUIDE_CONFIG[resolvedAgentType];
};
