import type {
  HeteroPermissionMode,
  ServerDefaultHeterogeneousModelDescriptor,
} from '@lobechat/types';

import type { AgentPromptInput } from '../protocol/types';
import type {
  HeterogeneousProviderBindingProtocol,
  HeterogeneousProviderBindingResolution,
} from '../providerBinding/types';

/** Everything a one-shot CLI launch varies on; Desktop and `lh hetero exec` fill the same shape. */
export interface HarnessLaunchArgsParams {
  /**
   * (Codex) Run-context `-c` overrides from the caller's environment, placed
   * before `extraArgs` so a caller can still override them.
   */
  configArgs?: readonly string[];
  /**
   * (Codex) Directory the run happens in. `exec resume` otherwise keeps the
   * thread's saved cwd, so a session moved to another directory or worktree
   * would keep working in the old one.
   */
  cwd?: string;
  /** Session and caller args, appended after the harness's preset flags. */
  extraArgs: readonly string[];
  /** Stream partial deltas (Claude Code, CodeBuddy). */
  includePartialMessages: boolean;
  /** Input flags from `buildAgentInput` and the conversation input (Codex `--image`, Kimi `--prompt`). */
  inputArgs: readonly string[];
  /** (Claude Code) Input stays open, so each consumed message is replayed. */
  liveInput: boolean;
  /** MCP config file the host wrote for this run (Claude Code, CodeBuddy, Qoder). */
  mcpConfigPath?: string;
  /** (Claude Code) Permission mode the topic picked; absent allows every action. */
  permissionMode?: HeteroPermissionMode;
  /** (Claude Code) Someone answers permission prompts; without, a mode fails closed. */
  permissionPrompts: boolean;
  /** Native session id to resume; absent for a fresh session. */
  resumeSessionId?: string;
}

/** The `lh` guide and prompt a run answering a LobeHub conversation starts with. */
/** `P` is the prompt as given: a prewarmed run passes one it does not have yet. */
export interface HarnessConversationInput<
  P extends AgentPromptInput | Promise<AgentPromptInput> = AgentPromptInput,
> {
  args: string[];
  prompt: P;
}

export interface HarnessConversationInputParams {
  extraArgs: readonly string[];
  resumed: boolean;
  /** Detected CLI version, when known. */
  version?: string;
}

export interface ProviderBindingFilePlan {
  content: string;
  /** Relative to the profile or run directory the plan lists it under. */
  path: string;
}

export interface ProviderBindingPlan {
  args: string[];
  /** Release transient resources created while preparing the binding. */
  cleanup?: () => Promise<void>;
  /** Best-effort synchronous release for app shutdown. */
  cleanupSync?: () => void;
  env: Record<string, string>;
  /** Native selector ID for transports that select models after the handshake. */
  model?: string;
  /** Environment variable that receives the per-prompt server operation token. */
  operationTokenEnvKey?: string;
  profileFiles?: ProviderBindingFilePlan[];
  runFiles?: ProviderBindingFilePlan[];
}

/** A local proxy that re-signs requests for a CLI that cannot send the provider's credentials itself. */
export interface ProviderBindingProxy {
  /** Key the CLI sends to the proxy; never the provider's own key. */
  clientApiKey: string;
  close: () => Promise<void>;
  closeSync: () => void;
  endpoint: string;
}

export type StartProviderBindingProxy = (params: {
  apiKey: string;
  endpoint?: string;
  /** The proxy re-signs only these two wire protocols. */
  protocol: Extract<
    HeterogeneousProviderBindingProtocol,
    'anthropic-messages' | 'openai-chat-completions'
  >;
}) => Promise<ProviderBindingProxy>;

export interface PrepareProviderBindingContext {
  args: string[];
  env?: Record<string, string>;
  profileDir: string;
  resolution: HeterogeneousProviderBindingResolution;
  /** Host-owned proxy, for harnesses whose CLI cannot reach the provider directly (Kimi Code). */
  startProxy: StartProviderBindingProxy;
}

export interface PrepareServerDefaultBindingContext {
  args: string[];
  endpoint: string;
  env?: Record<string, string>;
  model: string;
  /** The model's card as the deployment describes it; absent when it could not be read. */
  modelDescriptor?: ServerDefaultHeterogeneousModelDescriptor;
  profileDir: string;
}

/**
 * How one harness is launched. Node-only, unlike its `definition.ts`: Desktop and
 * `lh hetero exec` both read the launch from here, so each CLI's argv has one source.
 */
export interface HarnessRuntime {
  /** One-shot CLI argv; absent for harnesses that run only over a session transport (ACP, RPC). */
  buildArgs?: (params: HarnessLaunchArgsParams) => string[];
  /** Folds the `lh` guide into a run that answers a LobeHub conversation. */
  prepareConversationInput?: <P extends AgentPromptInput | Promise<AgentPromptInput>>(
    prompt: P,
    params: HarnessConversationInputParams,
  ) => Promise<HarnessConversationInput<P>>;
  /** Runs the CLI on a LobeHub provider the user selected. */
  prepareProviderBinding?: (
    context: PrepareProviderBindingContext,
  ) => Promise<ProviderBindingPlan> | ProviderBindingPlan;
  /** Runs the CLI on LobeHub's server-default models through the gateway ingress. */
  prepareServerDefaultBinding?: (
    context: PrepareServerDefaultBindingContext,
  ) => Promise<ProviderBindingPlan> | ProviderBindingPlan;
  /** (Claude Code) Input stays open for the whole process on hosts that render live. */
  readonly supportsLiveInput?: boolean;
}
