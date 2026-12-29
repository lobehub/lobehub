/**
 * Producer-side helpers for converting external agent CLI output into the
 * unified `AgentStreamEvent` wire shape. Imported by:
 *   - Electron main (`HeterogeneousAgentCtr`) — desktop CC / Codex flow
 *   - The future `lh hetero exec` CLI — sandbox + terminal flow ()
 *
 * Consumers (renderer executor, server `heteroIngest` handler) never need to
 * touch adapters — every event reaching them is already an `AgentStreamEvent`.
 *
 * `AgentStreamEvent` itself is re-exported here so producer-side callers
 * (desktop main, CLI sandbox) only depend on this package, not on
 * `@lobechat/agent-gateway-client` (which is a browser-side WebSocket client
 * that producers have no business pulling in).
 */
export {
  ANTIGRAVITY_RELAY_GEMINI_DIR_ENV,
  type AntigravityAcpLaunch,
  buildAntigravityAcpLaunch,
  type BuildAntigravityAcpLaunchOptions,
  getAntigravitySpawnEnv,
} from '../adapters/antigravity/launch';
export {
  type AntigravityAcpPromptBlock,
  AntigravityAcpSession,
  type AntigravityAcpSessionOptions,
  buildAntigravityAcpPrompt,
  isAntigravityAcpSessionNotFoundError,
} from '../adapters/antigravity/session';
export {
  buildClaudeSdkUserMessageFromStreamJson,
  ClaudeAgentSdkSession,
  type ClaudeAgentSdkSessionOptions,
} from '../adapters/claudeCode/sdkSession';
export {
  buildCodexAppServerArgs,
  buildCodexAppServerInput,
  buildCodexAppServerThreadParams,
  type CodexAgentHandleOptions,
  CodexAppServerClient,
  type CodexAppServerClientOptions,
  CodexAppServerConnectionError,
  CodexAppServerRpcError,
  CodexThreadSession,
  type CodexThreadSessionOptions,
  createCodexAgentHandle,
  getCodexAppServerUnsupportedArgs,
  isCodexAppServerCompatibilityError,
  pickCodexRunProvenance,
} from '../adapters/codex/appServer';
export { CodexFileChangeTracker } from '../adapters/codex/fileChangeTracker';
export {
  type CodexInitialModelResolution,
  type CodexInitialModelSource,
  type CodexSessionModelInfo,
  getCodexHome,
  parseCodexModelFromArgs,
  parseCodexProfileFromArgs,
  readCodexSessionModel,
  resolveCodexInitialModel,
} from '../adapters/codex/modelResolution';
export {
  buildCodexLobeHubContextArgs,
  buildCodexShellEnvSetArgs,
  CODEX_LOBEHUB_CONTEXT_ENV_KEYS,
  type CodexJwtFile,
  createCodexJwtFile,
  LOBEHUB_JWT_FILE_ENV,
  refreshCodexJwtFiles,
  toTomlBasicString,
} from '../adapters/codex/shellEnv';
export {
  buildCopilotAcpArgs,
  buildCopilotAcpPrompt,
  type CopilotAcpImagePromptBlock,
  type CopilotAcpModelCatalog,
  type CopilotAcpPromptBlock,
  CopilotAcpSession,
  type CopilotAcpSessionOptions,
  type CopilotAcpTextPromptBlock,
  isCopilotAcpSessionNotFoundError,
  listCopilotAcpModels,
  type ListCopilotAcpModelsOptions,
  parseCopilotAcpModelCatalog,
} from '../adapters/copilot/session';
export {
  buildCursorAcpArgs,
  buildCursorAcpPrompt,
  CursorAcpSession,
  type CursorAcpSessionOptions,
  type CursorAcpTextPromptBlock,
  isCursorAcpSessionNotFoundError,
  normalizeCursorQuestion,
} from '../adapters/cursor/acpSession';
export {
  detectDshCommand,
  DSH_ACP_PROFILE_ARGS,
  DSH_COMMAND,
  DSH_MIN_VERSION,
  DSH_VERSION_PATTERN,
  DshAcpSession,
  type DshAcpSessionHandle,
  type DshAcpSessionOptions,
  isDshAcpSessionNotFoundError,
  resolveDshSpawnCommand,
  spawnDshAcpSession,
  type SpawnDshAcpSessionOptions,
} from '../adapters/deepseekHarness/session';
export {
  buildDevinAcpArgs,
  buildDevinAcpPrompt,
  type DevinAcpImagePromptBlock,
  type DevinAcpPromptBlock,
  DevinAcpSession,
  type DevinAcpSessionOptions,
  type DevinAcpTextPromptBlock,
  isDevinAcpSessionNotFoundError,
} from '../adapters/devin/session';
export {
  buildDroidAcpArgs,
  buildDroidAcpPrompt,
  type DroidAcpImagePromptBlock,
  type DroidAcpModelCatalog,
  type DroidAcpPromptBlock,
  DroidAcpSession,
  type DroidAcpSessionOptions,
  type DroidAcpTextPromptBlock,
  isDroidAcpSessionNotFoundError,
  listDroidAcpModels,
  type ListDroidAcpModelsOptions,
  parseDroidAcpModelCatalog,
} from '../adapters/droid/session';
export {
  buildGrokAcpArgs,
  buildGrokAcpPrompt,
  type GrokAcpContentBlock,
  GrokAcpSession,
  type GrokAcpSessionOptions,
} from '../adapters/grokBuild/session';
export {
  ACP_PROTOCOL_VERSION,
  AcpAgentSession,
  type AcpAgentSessionConfig,
  type AcpAgentSessionOptions,
  type AcpPermissionOption,
  parseAcpPermissionOptions,
  selectAcpPermissionOption,
} from '../core/acp/agentSession';
export {
  type AcpRpcErrorData,
  type AcpRpcMessage,
  AcpRpcResponseError,
  AcpServerRequestError,
  AcpStdioClient,
  type AcpStdioClientOptions,
} from '../core/acp/stdioClient';
export type { UsageData } from '../types';
export {
  AgentStreamPipeline,
  type AgentStreamPipelineOptions,
  type UploadHeterogeneousImage,
} from './agentStreamPipeline';
export {
  classifyHeteroProcessFailure,
  type ClassifyHeteroProcessFailureParams,
  HETERO_WORKING_DIRECTORY_NOT_FOUND,
  isHeteroStatusGuideErrorData,
} from './classifyProcessFailure';
export { type CliSpawnPlan, resolveCliSpawnPlan } from './cliSpawn';
export {
  createFileStoreImageUploader,
  type FileStoreCreateFileInput,
  type FileStorePort,
} from './fileStoreImageUploader';
export {
  type AgentContentBlock,
  type AgentImageBlock,
  type AgentImageSource,
  type AgentInputPlan,
  type AgentPromptInput,
  type AgentTextBlock,
  buildAgentInput,
  type BuildAgentInputOptions,
  buildHeteroExecStdinPayload,
  type HeteroExecImageRef,
  materializeImageToPath,
  type NormalizedImage,
  normalizeImage,
  type NormalizeImageOptions,
} from './input';
export { JsonlStreamProcessor } from './jsonlProcessor';
export {
  buildLobeHubCliPluginFiles,
  CLAUDE_CODE_PLUGIN_SKILLS_MIN_VERSION,
  claudeCodeLoadsPluginSkills,
  type ClaudeCodeLobeHubCliDelivery,
  LOBEHUB_CLI_PLUGIN_NAME,
  LOBEHUB_CLI_SKILL_NAME,
  omitLobeHubCliGuide,
  prepareClaudeCodeLobeHubCli,
  resolveLobeHubCliPluginDir,
} from './lobeHubCliPlugin';
// NOTE: `resolveCliCommand` is intentionally NOT re-exported here. It runs
// `promisify(execFile)` at module load, which throws under a partial
// `node:child_process` mock — and this barrel is widely imported (e.g. for
// `resolveCliSpawnPlan`), so pulling it in would break unrelated suites at
// import time. Import it from the dedicated `@lobechat/heterogeneous-agents/
// resolveCliCommand` subpath instead.
export { AMP_BASE_ARGS } from '../adapters/amp/runtime';
export {
  CANCEL_QUEUED_MESSAGE_ANSWER_TIMEOUT_MS,
  cancelClaudeCodeQueuedMessage,
} from '../adapters/claudeCode/cancelQueuedMessage';
export {
  buildClaudeCodeDirectEnv,
  type BuildClaudeCodeDirectEnvInput,
  type BuildClaudeCodeDirectEnvResult,
  normalizeAnthropicSdkBaseURL,
  sanitizeClaudeCodeDirectArgs,
  sanitizeClaudeCodeDirectEnv,
} from '../adapters/claudeCode/directEnv';
export {
  type ClaudeCodeControlRequest,
  type ClaudeCodeControlRequestHandle,
  type ClaudeCodeControlResponse,
  type ClaudeCodeLiveExit,
  ClaudeCodeLiveInput,
  resolveClaudeCodeLiveRuntimeEnd,
} from '../adapters/claudeCode/liveInput';
export {
  type ClaudeCodeMcpServerState,
  type ClaudeCodeMcpStartupOutcome,
  type ClaudeCodeMcpStartupResult,
  hasClaudeAiConnectors,
  MCP_STARTUP_PHASE,
  type McpStartupEventData,
} from '../adapters/claudeCode/mcpStartupWait';
export { CLAUDE_CODE_BASE_ARGS } from '../adapters/claudeCode/runtime';
export { readClaudeCodeSessionCost } from '../adapters/claudeCode/sessionCost';
export { STOP_TASK_ANSWER_TIMEOUT_MS, stopClaudeCodeTask } from '../adapters/claudeCode/stopTask';
export {
  CLAUDE_CODE_APPEND_SYSTEM_PROMPT_FILE_MIN_VERSION,
  claudeCodeAppendsSystemPromptFile,
  type ClaudeCodeSystemPrompt,
  prepareClaudeCodeSystemPrompt,
} from '../adapters/claudeCode/systemPrompt';
export {
  ensureClaudeCodeResumeTranscript,
  type EnsureResumeTranscriptReason,
  type EnsureResumeTranscriptResult,
  findClaudeCodeTranscriptPath,
  resolveClaudeCodeTranscriptPath,
} from '../adapters/claudeCode/transcript/ensureResume';
export { CODEBUDDY_BASE_ARGS } from '../adapters/codeBuddy/runtime';
export {
  CODEX_BYPASS_APPROVALS_AND_SANDBOX_ARG,
  CODEX_DEFAULT_EXECUTION_ARGS,
  CODEX_EXECUTION_MODE_FLAGS,
  CODEX_REQUIRED_ARGS,
} from '../adapters/codex/runtime';
export { KIMI_CODE_BASE_ARGS } from '../adapters/kimiCode/runtime';
export { OPENCODE_BASE_ARGS } from '../adapters/opencode/runtime';
export { QODER_BASE_ARGS } from '../adapters/qoder/runtime';
export { getHarnessArgsBuilder, getHarnessRuntime } from '../adapters/runtimes';
export type {
  HarnessConversationInput,
  HarnessLaunchArgsParams,
  HarnessRuntime,
  PrepareProviderBindingContext,
  PrepareServerDefaultBindingContext,
  ProviderBindingFilePlan,
  ProviderBindingPlan,
  ProviderBindingProxy,
  StartProviderBindingProxy,
} from '../adapters/runtimeTypes';
export {
  buildTraeAcpArgs,
  TraeAcpSession,
  type TraeAcpSessionOptions,
} from '../adapters/trae/session';
export {
  buildTraeAcpPrompt,
  type TraeAcpImagePromptBlock,
  type TraeAcpPromptBlock,
  type TraeAcpTextPromptBlock,
} from '../core/acp/prompt';
export { getHeterogeneousAgentSpawnEnv } from './presetEnv';
export {
  HeteroPrewarmHost,
  type HeteroPrewarmHostOptions,
  type PrewarmDispatchLaunch,
} from './prewarmHost';
export {
  HeteroPrewarmPool,
  type HeteroPrewarmPoolOptions,
  type HeteroPrewarmWarmResult,
  type PrewarmSpareSpec,
  prewarmSpecKey,
} from './prewarmPool';
export { createPrewarmRunContext, type PrewarmRunContext } from './prewarmRunContext';
export {
  type HeterogeneousAgentRuntimeState,
  type HeterogeneousAgentRuntimeStatus,
  type HeterogeneousAgentRuntimeTask,
} from './runtimeStatus';
export {
  spawnAgent,
  type SpawnAgentHandle,
  type SpawnAgentMcpStartupWait,
  type SpawnAgentOptions,
  spawnTraeAcpAgent,
} from './spawnAgent';
export { toStreamEvent } from './streamEvent';
export type { AgentStreamEvent, AgentStreamEventType } from '@lobechat/agent-gateway-client';
