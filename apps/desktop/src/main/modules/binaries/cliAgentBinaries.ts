import type { LocalHeterogeneousAgentType } from '@lobechat/heterogeneous-agents';
import {
  detectHeterogeneousCliCommand,
  detectValidatedCommand,
} from '@lobechat/heterogeneous-agents/resolveCliCommand';

import type { BinarySpec, BinaryStatus } from '@/core/infrastructure/BinaryManager';
import { defineCommandBinary } from '@/core/infrastructure/BinaryManager';

// The command-resolution + validation logic (which/where lookup, login-shell
// PATH retry, well-known install fallbacks incl. app-bundled Codex CLIs,
// `--version` keyword validation) lives in the shared `@lobechat/heterogeneous-
// agents` package so the desktop manager path and the `lh hetero exec` CLI /
// sandbox path resolve binaries identically. This module only adapts it into
// the desktop `BinarySpec` shape.
export {
  detectHeterogeneousCliCommand,
  invalidateLoginShellPathCache,
} from '@lobechat/heterogeneous-agents/resolveCliCommand';

interface ValidatedBinaryOptions {
  candidates: string[];
  description: string;
  name: string;
  priority: number;
  validateFlag?: string;
  validateKeywords: string[];
  validatePattern?: RegExp;
}

const BARE_SEMVER_PATTERN = /^v?\d+\.\d+\.\d+(?:[-+][\dA-Za-z.-]+)?$/;

/**
 * Binary spec that resolves a command path via which/where, then validates
 * the binary by matching `--version` (or `--help`) output against a keyword
 * to avoid collisions with unrelated executables of the same name.
 */
const defineValidatedBinary = (options: ValidatedBinaryOptions): BinarySpec => {
  const { candidates, description, name, priority, ...validation } = options;

  return {
    description,
    async detect(): Promise<BinaryStatus> {
      for (const cmd of candidates) {
        const status = await detectValidatedCommand(cmd, validation);
        if (status.available) return status;
      }

      return { available: false };
    },
    name,
    priority,
  };
};

/**
 * Claude Code CLI
 * @see https://docs.claude.com/en/docs/claude-code
 *
 * Goes through `detectHeterogeneousCliCommand` so Finder/launchd-started
 * desktop builds can still discover user-local installs such as
 * `~/.local/bin/claude` when that directory is absent from the inherited PATH.
 */
export const claudeCodeBinary: BinarySpec = {
  description: 'Claude Code - Anthropic official agentic coding CLI',
  detect: (options) => detectHeterogeneousCliCommand('claude-code', 'claude', undefined, options),
  name: 'claude',
  priority: 1,
};

/** Tencent CodeBuddy CLI @see https://www.codebuddy.ai/docs/cli/installation */
export const codeBuddyBinary: BinarySpec = {
  description: 'CodeBuddy - Tencent agentic coding CLI',
  detect: (options) => detectHeterogeneousCliCommand('codebuddy', 'codebuddy', undefined, options),
  name: 'codebuddy',
  priority: 2,
};

/**
 * OpenAI Codex CLI
 * @see https://github.com/openai/codex
 *
 * Goes through `detectHeterogeneousCliCommand` so the app-bundled CLI
 * fallback applies here too, keeping the manager path and the custom-command
 * path in sync.
 */
export const codexBinary: BinarySpec = {
  description: 'Codex - OpenAI agentic coding CLI',
  detect: (options) => detectHeterogeneousCliCommand('codex', 'codex', undefined, options),
  name: 'codex',
  priority: 2,
};

/** GitHub Copilot CLI @see https://docs.github.com/en/copilot/how-tos/set-up/install-copilot-cli */
export const copilotBinary: BinarySpec = {
  description: 'GitHub Copilot - GitHub official agentic coding CLI',
  detect: (options) => detectHeterogeneousCliCommand('copilot', 'copilot', undefined, options),
  name: 'copilot',
  priority: 3,
};

/** Cursor Agent CLI @see https://cursor.com/docs/cli/installation */
export const cursorBinary: BinarySpec = {
  description: 'Cursor - Cursor agentic coding CLI',
  detect: (options) => detectHeterogeneousCliCommand('cursor', 'agent', undefined, options),
  name: 'agent',
  priority: 3,
};

/** Factory Droid CLI @see https://docs.factory.ai/cli/getting-started/quickstart */
export const droidBinary: BinarySpec = {
  description: 'Factory Droid - Factory agentic coding CLI',
  detect: (options) => detectHeterogeneousCliCommand('droid', 'droid', undefined, options),
  name: 'droid',
  priority: 3,
};

export const devinBinary: BinarySpec = {
  description: 'Devin - Cognition agentic coding CLI',
  detect: (options) => detectHeterogeneousCliCommand('devin', 'devin', undefined, options),
  name: 'devin',
  priority: 3,
};

/** xAI Grok Build CLI @see https://docs.x.ai/build/overview */
export const grokBuildBinary: BinarySpec = {
  description: 'Grok Build - xAI agentic coding CLI',
  detect: (options) => detectHeterogeneousCliCommand('grok-build', 'grok', undefined, options),
  name: 'grok',
  priority: 3,
};

/**
 * Amp CLI
 * @see https://ampcode.com/manual
 */
export const ampBinary: BinarySpec = {
  description: 'Amp - Sourcegraph agentic coding CLI',
  detect: (options) => detectHeterogeneousCliCommand('amp', 'amp', undefined, options),
  name: 'amp',
  priority: 3,
};

/**
 * OpenCode CLI
 * @see https://opencode.ai/docs
 */
export const opencodeBinary: BinarySpec = {
  description: 'OpenCode - Open source agentic coding CLI',
  detect: (options) => detectHeterogeneousCliCommand('opencode', 'opencode', undefined, options),
  name: 'opencode',
  priority: 4,
};

/**
 * Pi coding agent CLI
 * @see https://github.com/earendil-works/pi
 */
export const piBinary: BinarySpec = {
  description: 'Pi - Minimal coding agent CLI',
  detect: (options) => detectHeterogeneousCliCommand('pi', 'pi', undefined, options),
  name: 'pi',
  priority: 5,
};

/** Qoder CLI @see https://docs.qoder.com/cli/install.md */
export const qoderBinary: BinarySpec = {
  description: 'Qoder - AI coding agent CLI',
  detect: (options) => detectHeterogeneousCliCommand('qoder', 'qodercli', undefined, options),
  name: 'qodercli',
  priority: 6,
};

/** TRAE Enterprise CLI, capability-checked against its ACP runtime. */
export const traeBinary: BinarySpec = {
  description: 'TRAE CLI - ByteDance enterprise agentic coding CLI',
  detect: (options) => detectHeterogeneousCliCommand('trae', 'traecli', undefined, options),
  name: 'traecli',
  priority: 7,
};

/**
 * Google Gemini CLI
 * @see https://github.com/google-gemini/gemini-cli
 */
export const geminiCliBinary: BinarySpec = defineValidatedBinary({
  candidates: ['gemini'],
  description: 'Gemini CLI - Google agentic coding CLI',
  name: 'gemini',
  priority: 8,
  validateKeywords: ['gemini'],
  validatePattern: BARE_SEMVER_PATTERN,
});

/**
 * Qwen Code CLI
 * @see https://github.com/QwenLM/qwen-code
 */
export const qwenCodeBinary: BinarySpec = defineValidatedBinary({
  candidates: ['qwen'],
  description: 'Qwen Code - Alibaba Qwen agentic coding CLI',
  name: 'qwen',
  priority: 9,
  validateKeywords: ['qwen'],
  validatePattern: BARE_SEMVER_PATTERN,
});

/**
 * Kimi Code (Moonshot AI)
 * @see https://github.com/MoonshotAI/kimi-code
 */
export const kimiCliBinary: BinarySpec = {
  description: 'Kimi Code - Moonshot AI agentic coding CLI',
  detect: (options) => detectHeterogeneousCliCommand('kimi-code', 'kimi', undefined, options),
  name: 'kimi',
  priority: 10,
};

/**
 * Aider - AI pair programming CLI
 * Generic command spec; name collision is unlikely.
 * @see https://github.com/Aider-AI/aider
 */
export const aiderBinary: BinarySpec = defineCommandBinary('aider', {
  description: 'Aider - AI pair programming in your terminal',
  priority: 11,
});

/**
 * All CLI agent binaries
 */
export const heterogeneousCliAgentBinaries = {
  'antigravity': {
    description: 'Antigravity CLI - Google agentic coding CLI',
    detect: (options) => detectHeterogeneousCliCommand('antigravity', 'agy', undefined, options),
    name: 'agy',
    priority: 8,
  },
  'amp': ampBinary,
  'claude-code': claudeCodeBinary,
  'codebuddy': codeBuddyBinary,
  'codex': codexBinary,
  'copilot': copilotBinary,
  'cursor': cursorBinary,
  'droid': droidBinary,
  'devin': devinBinary,
  'grok-build': grokBuildBinary,
  'kimi-code': kimiCliBinary,
  'opencode': opencodeBinary,
  'pi': piBinary,
  'qoder': qoderBinary,
  'trae': traeBinary,
} satisfies Record<LocalHeterogeneousAgentType, BinarySpec>;

export const cliAgentBinaries: BinarySpec[] = [
  ...Object.values(heterogeneousCliAgentBinaries),
  geminiCliBinary,
  qwenCodeBinary,
  aiderBinary,
];
