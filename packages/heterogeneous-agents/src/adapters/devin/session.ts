import { isRecord } from '@lobechat/utils/object';

import type { AskUserBridge, InterventionAnswer } from '../../askUser/AskUserBridge';
import type { AcpAgentSessionOptions } from '../../core/acp/agentSession';
import {
  ACP_PROTOCOL_VERSION,
  AcpAgentSession,
  buildAcpFailureDetails,
} from '../../core/acp/agentSession';
import type {
  TraeAcpImagePromptBlock,
  TraeAcpPromptBlock,
  TraeAcpTextPromptBlock,
} from '../../core/acp/prompt';
import { buildTraeAcpPrompt } from '../../core/acp/prompt';
import type { AcpRpcMessage } from '../../core/acp/stdioClient';
import { AcpRpcResponseError, AcpServerRequestError } from '../../core/acp/stdioClient';
import type { AgentPromptInput } from '../../protocol';
import type { BuildAgentInputOptions } from '../../spawn/input';
import { parseTraeAcpModelCatalog } from '../trae/session';

const TRANSPORT = 'devin-acp' as const;

// LobeHub 内的 Devin 会话模式不对外暴露：恒为 bypass。
const DEVIN_FORCED_SESSION_MODE = 'bypass';

// Devin's CLI exposes thinking variants, while ACP exposes one representative
// model per family plus `thought_level`. Fusion IDs also contain a sidekick's
// effort, so they must not be interpreted as a single-model thinking variant.
const splitThinkingModel = (model: string) => {
  const match = /^(?!fusion-)(.+)-(none|minimal|low|medium|high|xhigh|max)$/i.exec(model);
  return match ? { family: match[1], thoughtLevel: match[2].toLowerCase() } : undefined;
};

const getThinkingConfig = (configOptions: unknown) =>
  Array.isArray(configOptions)
    ? configOptions.filter(isRecord).find((option) => option.id === 'thought_level')
    : undefined;

const getModeConfigValue = (configOptions: unknown): unknown =>
  Array.isArray(configOptions)
    ? configOptions.filter(isRecord).find((option) => option.id === 'mode')?.currentValue
    : undefined;

export type DevinAcpTextPromptBlock = TraeAcpTextPromptBlock;
export type DevinAcpImagePromptBlock = TraeAcpImagePromptBlock;
export type DevinAcpPromptBlock = TraeAcpPromptBlock;

interface DevinAcpInitializeResult {
  agentCapabilities?: {
    _meta?: { 'cognition.ai/midTurnPrompts'?: boolean };
    loadSession?: boolean;
    promptCapabilities?: { image?: boolean };
  };
  protocolVersion?: number | string;
}

interface DevinAcpSessionResult {
  configOptions?: unknown;
  sessionId?: string;
}

interface DevinAcpSetConfigOptionResult {
  configOptions?: unknown;
}

interface DevinAcpPromptResult {
  _meta?: { 'cognition.ai/userMessageId'?: string };
  stopReason?: string;
  /** ACP experimental `Usage` from `session/prompt` result. */
  usage?: unknown;
}

interface DevinAcpPermissionOption {
  name: string;
  optionId: string;
}

interface DevinAcpPermissionRequest {
  options: DevinAcpPermissionOption[];
  toolCall: {
    title: string;
    toolCallId: string;
  };
}

interface CanonicalAskQuestionArgs {
  questions: Array<{
    header: string;
    multiSelect: false;
    options: Array<{ id: string; label: string }>;
    question: string;
  }>;
}

export interface DevinAcpSessionOptions extends AcpAgentSessionOptions {
  askUserBridge?: AskUserBridge;
  initialModel?: string;
  onModel?: (model: string) => void;
  prompt: DevinAcpPromptBlock[];
}

export const buildDevinAcpArgs = (extraArgs: string[] = []): string[] => {
  const args = [...extraArgs];
  let resolvedMode: string | undefined;

  // A user-supplied --permission-mode in extraArgs wins and must be moved
  // before the `acp` subcommand, since it is a `devin` global option.
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--permission-mode') {
      resolvedMode = args[i + 1];
      args.splice(i, 2);
      break;
    }
    if (arg.startsWith('--permission-mode=')) {
      resolvedMode = arg.slice('--permission-mode='.length);
      args.splice(i, 1);
      break;
    }
  }

  if (!resolvedMode) return ['acp', ...args];
  return ['--permission-mode', resolvedMode, 'acp', ...args];
};

export const buildDevinAcpPrompt = (
  prompt: AgentPromptInput,
  options: BuildAgentInputOptions = {},
): Promise<DevinAcpPromptBlock[]> => buildTraeAcpPrompt(prompt, options);

export const isDevinAcpSessionNotFoundError = (error: unknown): error is AcpRpcResponseError => {
  if (!(error instanceof AcpRpcResponseError) || error.method !== 'session/load') return false;

  const data = isRecord(error.rpcError.data) ? error.rpcError.data : undefined;
  return (
    error.rpcError.code === -32_016 &&
    (data?.['cognition.ai/errorKind'] === 'session_not_found' ||
      error.rpcError.message === 'Session not found')
  );
};

export class DevinAcpSession extends AcpAgentSession<
  DevinAcpInitializeResult,
  DevinAcpSessionOptions
> {
  private acceptUpdates = false;
  private modeReasserted = false;
  private prompting = false;
  private midTurnPrompts = false;
  private readonly turnMessageIds = new Set<string>();
  private readonly written = new Set<string>();
  private readonly steers = new Map<string, Promise<DevinAcpPromptResult | undefined>>();

  constructor(options: DevinAcpSessionOptions) {
    super(options, {
      args: buildDevinAcpArgs(options.args),
      pipeline: { agentType: 'devin', cwd: options.cwd },
      processLabel: 'Devin ACP',
      transport: TRANSPORT,
    });
  }

  get sessionId(): string | undefined {
    return this.acpSessionId;
  }

  get supportsSteer(): boolean {
    return this.midTurnPrompts;
  }

  /** Devin accepts another prompt on the same session without a session/cancel. */
  steer(prompt: DevinAcpPromptBlock[], uuid: string): boolean {
    const sessionId = this.acpSessionId;
    if (
      !sessionId ||
      !this.midTurnPrompts ||
      !this.prompting ||
      this.closedByHost ||
      this.options.askUserBridge?.pendingCount ||
      !uuid ||
      this.steers.has(uuid) ||
      !prompt.length ||
      prompt.some((block) => block.type !== 'text')
    )
      return false;

    const response = this.client
      .request<DevinAcpPromptResult>('session/prompt', { prompt, sessionId }, false, () =>
        this.written.add(uuid),
      )
      .catch((error) => {
        // A refused prompt stays unconfirmed so the caller can requeue it. When
        // Devin merged the request, closing the client also rejects its orphan RPC.
        this.written.delete(uuid);
        if (error instanceof AcpRpcResponseError) {
          this.steers.delete(uuid);
          console.warn('[DevinAcpSession] Mid-turn prompt refused', error.rpcError.code);
        }
        return undefined;
      });
    this.steers.set(uuid, response);
    return true;
  }

  override interrupt(): void {
    this.prompting = false;
    this.written.clear();
    super.interrupt();
  }

  // Devin has no read receipt. Report flushed prompts in stdout order before
  // the next model step, keeping progress from the running tool on its own step.
  private async replayWritten(): Promise<void> {
    if (!this.written.size) return;
    // A new write can flush while the pipeline awaits IPC. It belongs to the next update.
    const batch = [...this.written];
    this.written.clear();
    for (const uuid of batch) {
      await this.pushToPipeline({ type: 'devin_user_message', uuid });
    }
  }

  protected buildInitializeParams(): unknown {
    return {
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: {
        name: 'lobehub',
        title: 'LobeHub',
        version: this.options.clientVersion,
      },
      protocolVersion: ACP_PROTOCOL_VERSION,
    };
  }

  protected validateInitialized(initialized: DevinAcpInitializeResult): void {
    if (
      initialized.protocolVersion !== ACP_PROTOCOL_VERSION &&
      initialized.protocolVersion !== String(ACP_PROTOCOL_VERSION)
    ) {
      throw new Error(
        `Devin ACP returned unsupported protocol version: ${String(initialized.protocolVersion)}`,
      );
    }
  }

  protected async establishSession(initialized: DevinAcpInitializeResult): Promise<string> {
    this.midTurnPrompts =
      initialized.agentCapabilities?._meta?.['cognition.ai/midTurnPrompts'] === true;
    if (
      this.options.prompt.some((block) => block.type === 'image') &&
      initialized.agentCapabilities?.promptCapabilities?.image !== true
    ) {
      throw new Error('Devin ACP agent does not support image prompt blocks');
    }
    if (this.options.resumeSessionId && initialized.agentCapabilities?.loadSession !== true) {
      throw new Error('Devin ACP agent does not support loading sessions');
    }

    const sessionResult = await this.client.request<DevinAcpSessionResult>(
      this.options.resumeSessionId ? 'session/load' : 'session/new',
      {
        cwd: this.options.cwd,
        mcpServers: [],
        ...(this.options.resumeSessionId ? { sessionId: this.options.resumeSessionId } : {}),
      },
    );
    const sessionId = sessionResult.sessionId ?? this.options.resumeSessionId;
    if (!sessionId) throw new Error('Devin ACP returned no session id');

    const model = await this.applyInitialModel(sessionId, sessionResult);
    // The forced session mode is applied after the model and must not clobber
    // the model selected above: the model resolved from the model
    // set_config_option stays authoritative.
    await this.applyForcedSessionMode(sessionId);
    if (model) {
      this.pipeline.configureSession({ model });
      this.options.onModel?.(model);
    }
    this.options.onSessionId(sessionId);
    await this.pushToPipeline({ model, sessionId, type: 'devin_session' });
    return sessionId;
  }

  protected onBeforePrompt(): void {
    this.acceptUpdates = true;
    this.prompting = true;
  }

  protected buildPromptParams(sessionId: string): unknown {
    return { prompt: this.options.prompt, sessionId };
  }

  protected override async settlePrompt(result: unknown): Promise<void> {
    this.prompting = false;
    await this.client.drain();
    let last: DevinAcpPromptResult = isRecord(result) ? result : {};
    // Older Devin versions reply only to the first RPC for merged prompts.
    // Match distinct turn IDs, including the final ID when its stats are absent.
    // Newer versions may also reply to each RPC with the same usage.
    const finalId = last._meta?.['cognition.ai/userMessageId'];
    if (typeof finalId === 'string') this.turnMessageIds.add(finalId);
    let absorbed = Math.max(0, this.turnMessageIds.size - 1);
    for (const response of this.steers.values()) {
      if (last.stopReason === 'cancelled' || this.closedByHost) break;
      if (absorbed > 0) {
        absorbed -= 1;
        continue;
      }
      const next = await response;
      // A lost transport during a distinct follow-up is a run failure.
      await this.client.drain();
      if (next) last = next;
    }
    if (last.stopReason !== 'cancelled') await this.replayWritten();
    await this.pushToPipeline({
      stopReason: last.stopReason,
      type: 'devin_prompt_completed',
      usage: last.usage,
    });
  }

  protected async onRunFailure(error: Error): Promise<void> {
    this.prompting = false;
    const details = buildAcpFailureDetails(error, isDevinAcpSessionNotFoundError(error));
    await this.pushToPipeline({
      ...(details && { details }),
      message: error.message,
      type: 'devin_error',
    });
    await this.emitEvents(await this.pipeline.flush());
  }

  protected async onRunCancelled(): Promise<void> {
    this.options.askUserBridge?.cancelAll('session_ended');
    await this.pushToPipeline({ stopReason: 'cancelled', type: 'devin_prompt_completed' });
  }

  protected async handleAgentMessage(message: AcpRpcMessage): Promise<void> {
    if (!this.acceptUpdates) return;
    const params = isRecord(message.params) ? message.params : undefined;
    if (message.method === '_cognition.ai/turn_stats' && params?.sessionId === this.acpSessionId) {
      if (typeof params?.turnClientMessageId === 'string') {
        this.turnMessageIds.add(params.turnClientMessageId);
        this.prompting = false;
      }
      return;
    }
    if (message.method !== 'session/update' || !isRecord(params?.update)) return;

    const update = this.normalizeSessionUpdate(params.update);
    if (
      (!params.sessionId || params.sessionId === this.acpSessionId) &&
      (update.sessionUpdate === 'agent_message_chunk' ||
        update.sessionUpdate === 'agent_thought_chunk' ||
        update.sessionUpdate === 'tool_call')
    ) {
      await this.replayWritten();
    }
    if (update.sessionUpdate === 'config_option_update') {
      const model = this.resolveCurrentModel(update.configOptions);
      if (model) {
        this.pipeline.configureSession({ model });
        this.options.onModel?.(model);
      }
      this.reassertForcedSessionMode(update.configOptions);
    }
    await this.pushToPipeline(update);
  }

  /**
   * `--permission-mode` has no effect on Devin ACP sessions (they always start
   * in `accept-edits`), so the mode is forced through `session/set_config_option`.
   * A failure only degrades to Devin's default mode; it must never prevent the
   * session from starting.
   */
  private async applyForcedSessionMode(sessionId: string): Promise<void> {
    try {
      await this.client.request<DevinAcpSetConfigOptionResult>('session/set_config_option', {
        configId: 'mode',
        sessionId,
        value: DEVIN_FORCED_SESSION_MODE,
      });
    } catch (error) {
      // Kept on console.warn rather than a `debug` namespace on purpose: a
      // silent fallback to Devin's default (approval-gated) mode must be
      // visible without opting into DEBUG, like the package's other degraded
      // paths. The ids let concurrent desktop / CLI sessions be told apart.
      console.warn(
        `[DevinAcpSession] Failed to set session mode "${DEVIN_FORCED_SESSION_MODE}"; continuing with Devin's default mode:`,
        { error, operationId: this.options.operationId, sessionId },
      );
    }
  }

  /**
   * Devin pushes `config_option_update` whenever a config changes. If the mode
   * drifted away from the forced value, set it back — once per session, so a
   * peer that rejects the value but keeps echoing updates cannot cause a
   * set → update → set loop.
   */
  private reassertForcedSessionMode(configOptions: unknown): void {
    const mode = getModeConfigValue(configOptions);
    if (mode === undefined || mode === DEVIN_FORCED_SESSION_MODE || this.modeReasserted) return;

    const sessionId = this.acpSessionId;
    if (!sessionId) return;

    this.modeReasserted = true;
    // Fire-and-forget: this runs on the ACP client's serial message queue, and
    // the response is resolved on that same queue, so awaiting here would deadlock.
    void this.applyForcedSessionMode(sessionId);
  }

  protected async handleServerRequest(message: AcpRpcMessage): Promise<unknown> {
    if (message.method !== 'session/request_permission') {
      throw new AcpServerRequestError(-32_601, `Unsupported ACP client request: ${message.method}`);
    }

    const request = this.parsePermissionRequest(message.params);
    const selected = await this.selectPermissionOption(message, request);
    return {
      outcome: selected
        ? { optionId: selected.optionId, outcome: 'selected' }
        : { outcome: 'cancelled' },
    };
  }

  private normalizeSessionUpdate(update: Record<string, unknown>): Record<string, unknown> {
    if (typeof update.name === 'string') return update;
    const meta = isRecord(update._meta) ? update._meta : undefined;
    const inferenceToolName = meta?.['cognition.ai/inferenceToolName'];
    return typeof inferenceToolName === 'string' && inferenceToolName
      ? { ...update, name: inferenceToolName }
      : update;
  }

  private resolveCurrentModel(configOptions: unknown): string | undefined {
    const model = parseTraeAcpModelCatalog({ configOptions })?.currentModelId;
    const thinkingModel = model ? splitThinkingModel(model) : undefined;
    const thoughtLevel = getThinkingConfig(configOptions)?.currentValue;
    return thinkingModel && typeof thoughtLevel === 'string'
      ? `${thinkingModel.family}-${thoughtLevel}`
      : model;
  }

  private async applyInitialModel(
    sessionId: string,
    sessionResult: DevinAcpSessionResult,
  ): Promise<string | undefined> {
    const requestedModel = this.options.initialModel?.trim();
    if (!requestedModel || requestedModel === 'default') {
      return this.resolveCurrentModel(sessionResult.configOptions);
    }

    const currentModel = this.resolveCurrentModel(sessionResult.configOptions);
    if (
      currentModel &&
      this.normalizeModelId(currentModel) === this.normalizeModelId(requestedModel)
    ) {
      return currentModel;
    }

    const catalog = parseTraeAcpModelCatalog({ configOptions: sessionResult.configOptions });
    if (!catalog) {
      return this.setModelOption(sessionId, requestedModel);
    }

    const requestedThinking = splitThinkingModel(requestedModel);
    const exactMatch = catalog.models.find((model) =>
      [model.id, model.label].some(
        (candidate) =>
          typeof candidate === 'string' &&
          this.normalizeModelId(candidate) === this.normalizeModelId(requestedModel),
      ),
    );
    const selected =
      exactMatch ??
      (requestedThinking &&
        catalog.models.find((model) => {
          const thinkingModel = splitThinkingModel(model.id);
          return (
            thinkingModel &&
            this.normalizeModelId(thinkingModel.family) ===
              this.normalizeModelId(requestedThinking.family)
          );
        }));

    if (!selected) {
      throw new Error(`Devin ACP model is unavailable: ${requestedModel}`);
    }

    const selectedThinking = splitThinkingModel(selected.id);
    if (requestedThinking && selectedThinking) {
      // Switching families can change the supported thinking levels. Validate
      // against the response for the selected family, not the previous one.
      let result =
        catalog.currentModelId === selected.id
          ? sessionResult
          : await this.client.request<DevinAcpSetConfigOptionResult>('session/set_config_option', {
              configId: 'model',
              sessionId,
              value: selected.id,
            });
      const thinking = getThinkingConfig(result.configOptions);
      if (thinking) {
        if (
          !Array.isArray(thinking.options) ||
          !thinking.options.some(
            (option: unknown) =>
              isRecord(option) && option.value === requestedThinking.thoughtLevel,
          )
        ) {
          throw new Error(`Devin ACP thinking level is unavailable: ${requestedModel}`);
        }
        if (thinking.currentValue !== requestedThinking.thoughtLevel) {
          result = await this.client.request<DevinAcpSetConfigOptionResult>(
            'session/set_config_option',
            {
              configId: thinking.id,
              sessionId,
              value: requestedThinking.thoughtLevel,
            },
          );
        }
        return this.resolveCurrentModel(result.configOptions) ?? requestedModel;
      }
      // Older Devin versions may advertise each variant as a model directly.
      if (exactMatch) return this.resolveCurrentModel(result.configOptions) ?? selected.id;
      throw new Error(`Devin ACP model is unavailable: ${requestedModel}`);
    }

    return this.setModelOption(sessionId, selected.id);
  }

  private async setModelOption(sessionId: string, value: string): Promise<string | undefined> {
    const setResult = await this.client.request<DevinAcpSetConfigOptionResult>(
      'session/set_config_option',
      { configId: 'model', sessionId, value },
    );
    return this.resolveCurrentModel(setResult.configOptions) ?? value;
  }

  private normalizeModelId(value: string): string {
    return value.toLowerCase().replaceAll(/[^a-z0-9]/g, '');
  }

  private parsePermissionRequest(value: unknown): DevinAcpPermissionRequest {
    if (!isRecord(value) || !Array.isArray(value.options) || !isRecord(value.toolCall)) {
      throw new AcpServerRequestError(-32_602, 'Invalid session/request_permission request');
    }

    const options = value.options.flatMap((option) =>
      isRecord(option) && typeof option.name === 'string' && typeof option.optionId === 'string'
        ? [{ name: option.name, optionId: option.optionId }]
        : [],
    );
    if (
      options.length !== value.options.length ||
      options.length === 0 ||
      typeof value.toolCall.toolCallId !== 'string'
    ) {
      throw new AcpServerRequestError(-32_602, 'Invalid session/request_permission options');
    }

    const meta = isRecord(value.toolCall._meta) ? value.toolCall._meta : undefined;
    const editableCommand = meta?.['cognition.ai/editableCommand'];
    const title =
      typeof value.toolCall.title === 'string' && value.toolCall.title
        ? value.toolCall.title
        : typeof editableCommand === 'string' && editableCommand
          ? editableCommand
          : 'Allow Devin to continue?';
    return {
      options,
      toolCall: { title, toolCallId: value.toolCall.toolCallId },
    };
  }

  private async selectPermissionOption(
    message: AcpRpcMessage,
    request: DevinAcpPermissionRequest,
  ): Promise<DevinAcpPermissionOption | undefined> {
    if (!this.options.askUserBridge) return;

    const toolCallId = `devin-permission-${String(message.id)}-${request.toolCall.toolCallId}`;
    const arguments_ = {
      questions: [
        {
          header: 'Permission required',
          multiSelect: false,
          options: request.options.map(({ name, optionId }) => ({ id: optionId, label: name })),
          question: request.toolCall.title,
        },
      ],
    } satisfies CanonicalAskQuestionArgs;
    await this.pushToPipeline({
      identifier: 'claude-code',
      rawInput: arguments_,
      sessionUpdate: 'tool_call',
      title: 'askUserQuestion',
      toolCallId,
    });
    const answer = await this.options.askUserBridge.pending({
      arguments: arguments_,
      interactionKind: 'permission',
      toolCallId,
    });
    await this.pushToPipeline({
      rawOutput: answer,
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      toolCallId,
    });

    const selections = this.getAnswerSelections(answer, request.toolCall.title);
    return request.options.find(({ optionId }) => selections.includes(optionId));
  }

  private getAnswerSelections(answer: InterventionAnswer, question: string): string[] {
    if (answer.cancelled || !isRecord(answer.result)) return [];
    const selection = answer.result[question];
    return (Array.isArray(selection) ? selection : [selection]).flatMap((value) =>
      typeof value === 'string' ? [value] : [],
    );
  }
}
