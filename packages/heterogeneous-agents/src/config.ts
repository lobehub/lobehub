import type {
  AgentSteerCapability,
  ExternalAgentDescriptor,
  ExternalAgentInvocation,
  ExternalAgentListing,
  ExternalAgentPresetType,
  ExternalAgentRegistration,
  ExternalAgentType,
  HeterogeneousAgentDescriptor,
  HeterogeneousAgentInstallDescriptor,
  HeterogeneousAgentMenuLabelKey,
  HeterogeneousAgentType,
  HeterogeneousAgentUpdateDescriptor,
  LocalHeterogeneousAgentDescriptor,
  LocalHeterogeneousAgentType,
  LocalRuntimeHeterogeneousAgentDescriptor,
  LocalRuntimeHeterogeneousAgentType,
  RemoteHeterogeneousAgentDescriptor,
  RemoteHeterogeneousAgentType,
} from '@lobechat/types';
import {
  CUSTOM_EXTERNAL_AGENT_TYPE,
  EXTERNAL_AGENT_CONFIGS,
  EXTERNAL_AGENT_TYPES,
  getExternalAgentPreset,
  HETEROGENEOUS_AGENT_CONFIGS,
  isExternalAgentType,
  LOCAL_HETEROGENEOUS_AGENT_TYPES,
  LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS,
  REMOTE_HETEROGENEOUS_AGENT_CONFIGS,
} from '@lobechat/types';

import { ampDefinition } from './adapters/amp/definition';
import { claudeCodeDefinition } from './adapters/claudeCode/definition';
import { codeBuddyDefinition } from './adapters/codeBuddy/definition';
import { codexDefinition } from './adapters/codex/definition';
import { copilotDefinition } from './adapters/copilot/definition';
import { cursorDefinition } from './adapters/cursor/definition';
import { getHarnessDefinition } from './adapters/definitions';
import { droidDefinition } from './adapters/droid/definition';
import { grokBuildDefinition } from './adapters/grokBuild/definition';
import { openCodeDefinition } from './adapters/opencode/definition';
import { piDefinition } from './adapters/pi/definition';
import { qoderDefinition } from './adapters/qoder/definition';

export type {
  ExternalAgentDescriptor,
  ExternalAgentInvocation,
  ExternalAgentListing,
  ExternalAgentPresetType,
  ExternalAgentRegistration,
  ExternalAgentType,
  HeterogeneousAgentDescriptor,
  HeterogeneousAgentInstallDescriptor,
  HeterogeneousAgentMenuLabelKey,
  HeterogeneousAgentType,
  HeterogeneousAgentUpdateDescriptor,
  LocalHeterogeneousAgentDescriptor,
  LocalHeterogeneousAgentType,
  LocalRuntimeHeterogeneousAgentDescriptor,
  LocalRuntimeHeterogeneousAgentType,
  RemoteHeterogeneousAgentDescriptor,
  RemoteHeterogeneousAgentType,
};
export {
  CUSTOM_EXTERNAL_AGENT_TYPE,
  EXTERNAL_AGENT_CONFIGS,
  EXTERNAL_AGENT_TYPES,
  getExternalAgentPreset,
  HETEROGENEOUS_AGENT_CONFIGS,
  isExternalAgentType,
  LOCAL_HETEROGENEOUS_AGENT_TYPES,
  LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS,
  REMOTE_HETEROGENEOUS_AGENT_CONFIGS,
};

/** @deprecated Use `LocalHeterogeneousAgentDescriptor`. */
export type HeterogeneousAgentConfig = LocalHeterogeneousAgentDescriptor;
/** @deprecated Use `ExternalAgentDescriptor`. */
export type RemoteHeterogeneousAgentConfig = ExternalAgentDescriptor;

const LOCAL_HETERO_TYPES = new Set<string>(LOCAL_HETEROGENEOUS_AGENT_TYPES);
const LOCAL_RUNTIME_HETERO_TYPES = new Set<string>(
  LOCAL_RUNTIME_HETEROGENEOUS_AGENT_CONFIGS.map(({ type }) => type),
);

export const isLocalHeterogeneousType = (type: string): type is LocalHeterogeneousAgentType =>
  LOCAL_HETERO_TYPES.has(type);

/** @deprecated Use `isExternalAgentType`. */
export const isRemoteHeterogeneousType = (type: string): type is RemoteHeterogeneousAgentType =>
  isExternalAgentType(type);

export const isLocalRuntimeHeterogeneousType = (
  type: string,
): type is LocalRuntimeHeterogeneousAgentType => LOCAL_RUNTIME_HETERO_TYPES.has(type);

export const getHeterogeneousAgentConfig = (type: string) =>
  HETEROGENEOUS_AGENT_CONFIGS.find((config) => config.type === type);

export const getHeterogeneousAgentConfigOrThrow = (
  type: string,
): (typeof HETEROGENEOUS_AGENT_CONFIGS)[number] => {
  const config = getHeterogeneousAgentConfig(type);
  if (!config) throw new Error(`Unknown local heterogeneous agent type: "${type}"`);
  return config;
};

export const usesHeterogeneousSessionInitialModel = (type: string): boolean =>
  !!getHarnessDefinition(type)?.sessionInitialModel;

/**
 * Whether the agent's core instruction (`systemRole`) reaches this external
 * agent (`HarnessDefinition.appendsSystemPrompt`). Every other agent runs on its
 * own system prompt alone, so settings neither offer nor promise the instruction.
 */
export const usesHeterogeneousAgentSystemRole = (type: string | undefined): boolean =>
  !!type && !!getHarnessDefinition(type)?.appendsSystemPrompt;

/**
 * Whether a server-dispatched run of this heterogeneous agent type accepts
 * follow-up messages mid-run (`HarnessDefinition.steer`). Harnesses that omit
 * `steer` — as well as external/platform agents — take no input mid-run.
 */
export const getHeterogeneousAgentSteerCapability = (
  type: string | null | undefined,
): AgentSteerCapability => {
  if (!type) return 'supported';
  return getHarnessDefinition(type)?.steer ?? 'unsupported';
};

/** The one command a device may run by itself to install an agent's CLI, when it has one. */
export const getHeterogeneousAgentRemoteInstall = (
  type: string,
): HeterogeneousAgentInstallDescriptor['remote'] => {
  const install: HeterogeneousAgentInstallDescriptor | undefined =
    getHeterogeneousAgentConfig(type)?.install;
  return install?.remote;
};

/** How an agent's CLI updates, or `undefined` when it offers no update. */
export const getHeterogeneousAgentUpdate = (
  type: string,
): HeterogeneousAgentUpdateDescriptor | undefined => {
  const config = getHeterogeneousAgentConfig(type);
  return config && 'update' in config ? config.update : undefined;
};

export const resolveHeterogeneousAgentCommand = (type: string, command?: string): string => {
  const configuredCommand = command?.trim();
  return configuredCommand || getHeterogeneousAgentConfigOrThrow(type).defaultCommand;
};

export interface HeterogeneousAgentCliError {
  agentType: LocalHeterogeneousAgentType;
  code: 'auth_required' | 'cli_not_found';
  command: string;
  docsUrl: string;
  installCommands?: readonly string[];
  message: string;
  stderr?: string;
}

interface BuildHeterogeneousAgentCliErrorOptions {
  agentType: string;
  command?: string;
  stderr?: string;
}

export const buildHeterogeneousAgentCliNotFoundError = ({
  agentType,
  command,
  stderr,
}: BuildHeterogeneousAgentCliErrorOptions): HeterogeneousAgentCliError => {
  const descriptor = getHeterogeneousAgentConfigOrThrow(agentType);
  const resolvedCommand = resolveHeterogeneousAgentCommand(agentType, command);
  const cliTitle = /\bcli$/i.test(descriptor.title) ? descriptor.title : `${descriptor.title} CLI`;

  return {
    agentType: descriptor.type,
    code: 'cli_not_found',
    command: resolvedCommand,
    docsUrl: descriptor.install.docsUrl,
    installCommands: descriptor.install.commands,
    message: `${cliTitle} was not found. Install it and make sure \`${resolvedCommand}\` can be executed.`,
    ...(stderr ? { stderr } : {}),
  };
};

export const buildHeterogeneousAgentAuthRequiredError = ({
  agentType,
  command,
  stderr,
}: BuildHeterogeneousAgentCliErrorOptions): HeterogeneousAgentCliError => {
  const descriptor = getHeterogeneousAgentConfigOrThrow(agentType);

  return {
    agentType: descriptor.type,
    code: 'auth_required',
    command: resolveHeterogeneousAgentCommand(agentType, command),
    docsUrl: descriptor.auth.docsUrl,
    message: descriptor.auth.errorMessage,
    ...(stderr ? { stderr } : {}),
  };
};

const AUTH_REQUIRED_PATTERNS = new Map<LocalHeterogeneousAgentType, readonly RegExp[]>();

export const isHeterogeneousAgentAuthRequired = (agentType: string, detail: string): boolean => {
  const descriptor = getHeterogeneousAgentConfig(agentType);
  if (!descriptor) return false;

  let patterns = AUTH_REQUIRED_PATTERNS.get(descriptor.type);
  if (!patterns) {
    patterns = descriptor.auth.patterns.map((source) => new RegExp(source, 'i'));
    AUTH_REQUIRED_PATTERNS.set(descriptor.type, patterns);
  }

  return patterns.some((pattern) => pattern.test(detail));
};

// Compatibility exports for existing IPC consumers. Values are derived from
// the descriptor catalog rather than maintained as a second metadata table.
const ampDescriptor = getHeterogeneousAgentConfigOrThrow(ampDefinition.type);
const claudeCodeDescriptor = getHeterogeneousAgentConfigOrThrow(claudeCodeDefinition.type);
const codeBuddyDescriptor = getHeterogeneousAgentConfigOrThrow(codeBuddyDefinition.type);
const codexDescriptor = getHeterogeneousAgentConfigOrThrow(codexDefinition.type);
const copilotDescriptor = getHeterogeneousAgentConfigOrThrow(copilotDefinition.type);
const cursorDescriptor = getHeterogeneousAgentConfigOrThrow(cursorDefinition.type);
const droidDescriptor = getHeterogeneousAgentConfigOrThrow(droidDefinition.type);
const grokBuildDescriptor = getHeterogeneousAgentConfigOrThrow(grokBuildDefinition.type);
const openCodeDescriptor = getHeterogeneousAgentConfigOrThrow(openCodeDefinition.type);
const piDescriptor = getHeterogeneousAgentConfigOrThrow(piDefinition.type);
const qoderDescriptor = getHeterogeneousAgentConfigOrThrow(qoderDefinition.type);

export const AMP_CLI_INSTALL_COMMANDS = ampDescriptor.install.commands;
export const AMP_CLI_INSTALL_DOCS_URL = ampDescriptor.install.docsUrl;
export const CLAUDE_CODE_CLI_INSTALL_COMMANDS = claudeCodeDescriptor.install.commands;
export const CLAUDE_CODE_CLI_INSTALL_DOCS_URL = claudeCodeDescriptor.install.docsUrl;
export const CODEBUDDY_CLI_INSTALL_COMMANDS = codeBuddyDescriptor.install.commands;
export const CODEBUDDY_CLI_INSTALL_DOCS_URL = codeBuddyDescriptor.install.docsUrl;
export const CODEX_CLI_INSTALL_COMMANDS = codexDescriptor.install.commands;
export const CODEX_CLI_INSTALL_DOCS_URL = codexDescriptor.install.docsUrl;
export const COPILOT_CLI_INSTALL_COMMANDS = copilotDescriptor.install.commands;
export const COPILOT_CLI_INSTALL_DOCS_URL = copilotDescriptor.install.docsUrl;
export const CURSOR_CLI_INSTALL_COMMANDS = cursorDescriptor.install.commands;
export const CURSOR_CLI_INSTALL_DOCS_URL = cursorDescriptor.install.docsUrl;
export const DROID_CLI_INSTALL_COMMANDS = droidDescriptor.install.commands;
export const DROID_CLI_INSTALL_DOCS_URL = droidDescriptor.install.docsUrl;
export const GROK_BUILD_CLI_INSTALL_COMMANDS = grokBuildDescriptor.install.commands;
export const GROK_BUILD_CLI_INSTALL_DOCS_URL = grokBuildDescriptor.install.docsUrl;
export const OPENCODE_CLI_INSTALL_COMMANDS = openCodeDescriptor.install.commands;
export const OPENCODE_CLI_INSTALL_DOCS_URL = openCodeDescriptor.install.docsUrl;
export const PI_CLI_INSTALL_COMMANDS = piDescriptor.install.commands;
export const PI_CLI_INSTALL_DOCS_URL = piDescriptor.install.docsUrl;
export const QODER_CLI_AUTH_DOCS_URL = qoderDescriptor.auth.docsUrl;
export const QODER_CLI_INSTALL_COMMANDS = qoderDescriptor.install.commands;
export const QODER_CLI_INSTALL_DOCS_URL = qoderDescriptor.install.docsUrl;
