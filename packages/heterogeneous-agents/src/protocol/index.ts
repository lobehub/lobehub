export { ANTIGRAVITY_RELAY_GEMINI_DIR_ENV } from '../adapters/antigravity/launch';
export { buildClaudeCodeEntrypointEnv } from '../adapters/claudeCode/entrypoint';
export {
  DEVICE_AGENT_ENV_INTERNAL_KEYS,
  isBlockedDeviceAgentEnvKey,
  isSecretEnvKey,
  sanitizeDeviceAgentEnv,
} from '../deviceAgentEnv';
/**
 * Wire contract between hetero dispatch sites and the executing
 * `lh hetero exec` CLI. Pure and isomorphic — no fs, no process, no node-only
 * imports — so any dispatcher (desktop main, `lh connect` daemon, server
 * sandbox runner) can depend on it without dragging in the spawn machinery.
 *
 * Executor-side helpers that materialize this contract (`normalizeImage`,
 * `buildAgentInput`, `spawnAgent`, …) live under `./spawn` instead.
 */
export type {
  HeterogeneousAgentCancellationResult,
  HeterogeneousAgentCancellationSignal,
} from './cancellation';
export { buildHeteroExecStdinPayload, type HeteroExecImageRef } from './execStdinPayload';
export {
  LOBEHUB_CLI_GUIDE_CONTEXT,
  lobeHubCliGuide,
  lobeHubCliGuideBlock,
  lobeHubCliSkillBody,
  lobeHubCliSkillDescription,
} from './lobeHubCliGuide';
export {
  buildHeterogeneousPrompt,
  type HeterogeneousPromptContextProvider,
  HeterogeneousPromptEngine,
  type HeterogeneousPromptEngineInput,
  type HeterogeneousPromptImage,
} from './promptEngine';
export {
  HETERO_EXEC_INHERIT_PROCESS_GROUP_ENV,
  INHERITED_COMMAND_RUN_ENV_KEYS,
  INHERITED_RUN_IDENTITY_ENV_KEYS,
  stripInheritedCommandRunEnv,
  stripInheritedRunIdentity,
} from './runIdentityEnv';
export type {
  AgentContentBlock,
  AgentImageBlock,
  AgentImageSource,
  AgentPromptInput,
  AgentTextBlock,
} from './types';
