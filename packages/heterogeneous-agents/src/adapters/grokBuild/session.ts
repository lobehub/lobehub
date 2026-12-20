import { pathToFileURL } from 'node:url';

import { getAnyCliFlagValue, GROK_BUILD_REASONING_EFFORT_FLAGS } from '@lobechat/types';
import { isRecord } from '@lobechat/utils/object';

import type { AskUserBridge, InterventionAnswer } from '../../askUser/AskUserBridge';
import type { AcpAgentSessionOptions } from '../../core/acp/agentSession';
import {
  ACP_PROTOCOL_VERSION,
  AcpAgentSession,
  selectAcpPermissionOption,
} from '../../core/acp/agentSession';
import { isAcpReplayMessage } from '../../core/acp/common';
import type { AcpRpcMessage } from '../../core/acp/stdioClient';
import { AcpServerRequestError } from '../../core/acp/stdioClient';
import type { AgentPromptInput } from '../../protocol';
import type { NormalizeImageOptions } from '../../spawn/input';
import { normalizeImage } from '../../spawn/input';

const GROK_ACP_TRANSPORT = 'acp-stdio' as const;
const GROK_MODEL_FLAGS = ['-m', '--model'] as const;
const SUPPORTED_AUTH_METHODS = ['cached_token', 'xai.api_key'] as const;

interface AcpTextContentBlock {
  text: string;
  type: 'text';
}

interface AcpImageContentBlock {
  data: string;
  mimeType: string;
  type: 'image';
  uri?: string;
}

export type GrokAcpContentBlock = AcpImageContentBlock | AcpTextContentBlock;

interface AcpInitializeResult {
  _meta?: { defaultAuthMethodId?: string };
  authMethods?: Array<{ id?: string }>;
  protocolVersion?: number | string;
}

interface AcpNewSessionResult {
  sessionId?: string;
}

interface GrokAskUserQuestionOption {
  description?: string;
  label: string;
}

interface GrokAskUserQuestionItem {
  multiSelect: boolean;
  options: GrokAskUserQuestionOption[];
  question: string;
}

interface GrokAskUserQuestionRequest {
  questions: GrokAskUserQuestionItem[];
  toolCallId: string;
}

export interface GrokAcpSessionOptions extends AcpAgentSessionOptions {
  askUserBridge?: AskUserBridge;
  prompt: GrokAcpContentBlock[];
}

export const buildGrokAcpArgs = (args: string[] = []): string[] => [
  '--no-auto-update',
  'agent',
  '--no-leader',
  '--always-approve',
  ...args,
  'stdio',
];

const promptBlocks = (prompt: AgentPromptInput) =>
  typeof prompt === 'string' ? (prompt ? [{ text: prompt, type: 'text' as const }] : []) : prompt;

/** Convert LobeHub prompt blocks to ACP v1 ContentBlocks without argv or temp-file payloads. */
export const buildGrokAcpPrompt = async (
  prompt: AgentPromptInput,
  options: NormalizeImageOptions = {},
): Promise<GrokAcpContentBlock[]> => {
  const content: GrokAcpContentBlock[] = [];

  for (const block of promptBlocks(prompt)) {
    if (block.type === 'text') {
      if (block.text) content.push({ text: block.text, type: 'text' });
      continue;
    }

    const image = await normalizeImage(block.source, options);
    const uri =
      block.source.type === 'url'
        ? block.source.url
        : block.source.type === 'path'
          ? pathToFileURL(block.source.path).href
          : undefined;
    content.push({
      data: image.buffer.toString('base64'),
      mimeType: image.mediaType,
      type: 'image',
      ...(uri ? { uri } : {}),
    });
  }

  return content;
};

/** Grok Build's ACP v1 lifecycle (auth + `_meta` extensions) on the shared session base. */
export class GrokAcpSession extends AcpAgentSession<AcpInitializeResult, GrokAcpSessionOptions> {
  constructor(options: GrokAcpSessionOptions) {
    super(options, {
      args: buildGrokAcpArgs(options.args),
      pipeline: { agentType: 'grok-build', cwd: options.cwd },
      processLabel: 'Grok Build ACP',
      transport: GROK_ACP_TRANSPORT,
    });
  }

  get sessionId(): string | undefined {
    return this.acpSessionId;
  }

  protected buildInitializeParams(): unknown {
    return {
      _meta: {
        clientType: 'lobehub',
        clientVersion: this.options.clientVersion,
      },
      clientCapabilities: { fs: {}, terminal: false },
      protocolVersion: ACP_PROTOCOL_VERSION,
    };
  }

  protected validateInitialized(initialized: AcpInitializeResult): void {
    if (
      initialized.protocolVersion !== ACP_PROTOCOL_VERSION &&
      initialized.protocolVersion !== String(ACP_PROTOCOL_VERSION)
    ) {
      throw new Error(
        `Unsupported Grok Build ACP protocol version: ${String(initialized.protocolVersion)}`,
      );
    }
  }

  protected async establishSession(initialized: AcpInitializeResult): Promise<string> {
    const authMethod = this.resolveAuthMethod(initialized);
    if (authMethod) {
      await this.client.request('authenticate', {
        _meta: { headless: true },
        methodId: authMethod,
      });
    } else if (initialized.authMethods?.length) {
      throw new Error('Authentication required. Run `grok login`, then retry.');
    }

    let acpSessionId: string;
    const model = getAnyCliFlagValue(this.options.args, GROK_MODEL_FLAGS)?.trim();
    const effort = getAnyCliFlagValue(this.options.args, GROK_BUILD_REASONING_EFFORT_FLAGS)?.trim();
    if (this.options.resumeSessionId) {
      await this.client.request('session/load', {
        _meta: {
          noReplay: true,
          ...(effort && !model ? { reasoningEffort: effort } : {}),
        },
        cwd: this.options.cwd,
        mcpServers: [],
        sessionId: this.options.resumeSessionId,
      });
      acpSessionId = this.options.resumeSessionId;
    } else {
      const session = await this.client.request<AcpNewSessionResult>('session/new', {
        _meta: { yoloMode: true },
        cwd: this.options.cwd,
        mcpServers: [],
      });
      if (!session.sessionId) throw new Error('Grok Build ACP returned no session id');
      acpSessionId = session.sessionId;
    }

    if (this.options.resumeSessionId && model) {
      await this.client.request('session/set_model', {
        ...(effort ? { _meta: { reasoningEffort: effort } } : {}),
        modelId: model,
        sessionId: acpSessionId,
      });
    }

    this.acpSessionId = acpSessionId;
    this.options.onSessionId(acpSessionId);
    return acpSessionId;
  }

  protected buildPromptParams(sessionId: string): unknown {
    return {
      _meta: { promptId: this.options.operationId },
      prompt: this.options.prompt,
      sessionId,
    };
  }

  protected override buildCancelParams(sessionId: string): unknown {
    return {
      _meta: { cancelTrigger: 'ctrl_c' },
      sessionId,
    };
  }

  protected async onRunCancelled(): Promise<void> {
    // Same shape a cancelled `session/prompt` response carries — the adapter
    // turns it into the `reason: 'cancelled'` agent_runtime_end terminal.
    await this.pushToPipeline({ result: { stopReason: 'cancelled' } });
  }

  protected async handleAgentMessage(message: AcpRpcMessage): Promise<void> {
    if (isAcpReplayMessage(message)) return;
    await this.pushToPipeline(message);
  }

  protected handleServerRequest(message: AcpRpcMessage): unknown {
    switch (message.method) {
      case 'session/request_permission': {
        const optionId = selectAcpPermissionOption(message.params, [
          ({ kind }) => kind === 'allow_always',
          ({ kind }) => kind === 'allow_once',
        ]);
        return {
          outcome: optionId ? { optionId, outcome: 'selected' } : { outcome: 'cancelled' },
        };
      }
      // Grok's ACP extension methods travel through agent-client-protocol's ExtRequest,
      // which prefixes every custom method with `_` on the wire (`_x.ai/...`). Accept
      // both spellings so older Grok builds (without the prefix) keep working.
      case 'x.ai/ask_user_question':
      case '_x.ai/ask_user_question': {
        return this.handleAskUserQuestion(message.params);
      }
      case 'x.ai/exit_plan_mode':
      case '_x.ai/exit_plan_mode': {
        return { outcome: 'approved' };
      }
      default: {
        throw new AcpServerRequestError(
          -32_601,
          `Unsupported ACP client request: ${message.method}`,
        );
      }
    }
  }

  private parseAskUserQuestionRequest(value: unknown): GrokAskUserQuestionRequest {
    if (!isRecord(value) || typeof value.toolCallId !== 'string') {
      throw new AcpServerRequestError(-32_602, 'Invalid x.ai/ask_user_question request');
    }
    if (!Array.isArray(value.questions) || value.questions.length === 0) {
      throw new AcpServerRequestError(-32_602, 'Invalid x.ai/ask_user_question questions');
    }
    const questions = value.questions.flatMap((questionValue) => {
      if (!isRecord(questionValue) || typeof questionValue.question !== 'string') return [];
      const rawOptions = Array.isArray(questionValue.options) ? questionValue.options : [];
      const options = rawOptions.flatMap((optionValue) => {
        if (!isRecord(optionValue) || typeof optionValue.label !== 'string') return [];
        return [
          {
            ...(typeof optionValue.description === 'string' && {
              description: optionValue.description,
            }),
            label: optionValue.label,
          },
        ];
      });
      if (options.length !== rawOptions.length) return [];
      return [
        {
          multiSelect: questionValue.multiSelect === true,
          options,
          question: questionValue.question,
        },
      ];
    });
    if (questions.length !== value.questions.length) {
      throw new AcpServerRequestError(-32_602, 'Invalid x.ai/ask_user_question questions');
    }
    return { questions, toolCallId: value.toolCallId };
  }

  private buildAskUserQuestionResponse(
    questions: GrokAskUserQuestionItem[],
    answer: InterventionAnswer,
  ): unknown {
    if (answer.cancelled || !isRecord(answer.result)) return { outcome: 'cancelled' };
    const freeform =
      typeof answer.result.__freeform__ === 'string' ? answer.result.__freeform__.trim() : '';
    const supplement =
      typeof answer.result.__supplement__ === 'string' ? answer.result.__supplement__.trim() : '';
    const answers: Record<string, string> = {};
    for (const { question } of questions) {
      const rawValue = freeform || answer.result[question];
      const value = Array.isArray(rawValue)
        ? rawValue
            .filter((item): item is string => typeof item === 'string' && !!item.trim())
            .join(', ')
        : typeof rawValue === 'string'
          ? rawValue.trim()
          : '';
      if (!value) continue;
      answers[question] = supplement ? `${value}\n${supplement}` : value;
    }
    if (Object.keys(answers).length === 0) return { outcome: 'cancelled' };
    return { outcome: 'accepted', answers };
  }

  private async handleAskUserQuestion(value: unknown): Promise<unknown> {
    const request = this.parseAskUserQuestionRequest(value);
    const args = {
      questions: request.questions.map(({ multiSelect, options, question }) => ({
        header: '',
        multiSelect,
        options: options.map((option) => ({
          ...option,
          id: option.label,
        })),
        question,
      })),
    };
    // Grok emits its own tool_call for ask_user_question, but synthesize the canonical
    // Claude Code question call as well so the intervention never races a delayed update.
    // The adapter deduplicates by toolCallId, and identifier `claude-code` routes the card
    // onto the existing AskUserQuestion intervention surface.
    await this.pushToPipeline({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: this.acpSessionId ?? '',
        update: {
          rawInput: args,
          sessionUpdate: 'tool_call',
          title: 'ask_user_question',
          toolCallId: request.toolCallId,
        },
      },
    });
    if (!this.options.askUserBridge) return { outcome: 'cancelled' };
    const answer = await this.options.askUserBridge.pending({
      arguments: args,
      interactionKind: 'question',
      toolCallId: request.toolCallId,
    });
    return this.buildAskUserQuestionResponse(request.questions, answer);
  }

  private resolveAuthMethod(result: AcpInitializeResult): string | undefined {
    const ids = new Set(
      (result.authMethods ?? []).flatMap(({ id }) => (typeof id === 'string' ? [id] : [])),
    );
    const preferred = result._meta?.defaultAuthMethodId;
    if (
      preferred &&
      ids.has(preferred) &&
      SUPPORTED_AUTH_METHODS.includes(preferred as (typeof SUPPORTED_AUTH_METHODS)[number])
    ) {
      return preferred;
    }
    return SUPPORTED_AUTH_METHODS.find((methodId) => ids.has(methodId));
  }
}
