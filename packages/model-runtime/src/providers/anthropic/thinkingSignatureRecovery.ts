import debug from 'debug';

import { parseClaudeModelId } from './modelId';

const log = debug('lobe-model-runtime:claude-thinking-recovery');

/**
 * Claude rejects a replayed thinking block whose signature no longer verifies, with a 400
 * decided before any output. The common cause is the history-editing check (Claude Opus 5.5 /
 * Sonnet 5.5 / Haiku 5.5 / Fable 5.1 and later, enforced for accounts created on or after
 * 2026-08-31): a block is bound to the `system` prompt, `tools` and earlier messages it was
 * produced with, so a later change to any of them (the next day's system date, an injected
 * document, compressed history) fails every earlier block:
 * `messages.5.content.0: Invalid `signature` in `thinking` block. The block is bound to a
 * different conversation. …`
 * @see https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks
 */
const INVALID_THINKING_SIGNATURE = /invalid `?signature`? in `?thinking`? block/i;

interface ProviderErrorLike {
  $metadata?: { httpStatusCode?: number };
  error?: unknown;
  message?: unknown;
  status?: unknown;
}

const errorText = (error: ProviderErrorLike): string => {
  const parts = [typeof error.message === 'string' ? error.message : ''];
  if (error.error !== undefined) {
    try {
      parts.push(JSON.stringify(error.error));
    } catch {
      // A body that cannot be serialized adds nothing to match on.
    }
  }
  return parts.join(' ');
};

/**
 * Whether a provider error is Claude refusing a replayed thinking signature. Matches the
 * Anthropic SDK's `APIError` and Bedrock's `ValidationException`, which carry the same text.
 */
export const isInvalidThinkingSignatureError = (error: unknown): boolean => {
  if (!error || typeof error !== 'object') return false;

  const candidate = error as ProviderErrorLike;
  const status =
    typeof candidate.status === 'number' ? candidate.status : candidate.$metadata?.httpStatusCode;
  if (status !== undefined && status !== 400) return false;

  return INVALID_THINKING_SIGNATURE.test(errorText(candidate));
};

interface MessageWithContent {
  content: unknown;
  role: string;
}

const isThinkingBlock = (block: unknown): boolean => {
  if (!block || typeof block !== 'object') return false;
  const { type } = block as { type?: unknown };
  return type === 'thinking' || type === 'redacted_thinking';
};

const carriesThinking = (message: MessageWithContent): boolean =>
  Array.isArray(message.content) && message.content.some(isThinkingBlock);

/**
 * Drop every `thinking` / `redacted_thinking` block and keep each turn's text and `tool_use`
 * blocks: the documented recovery for a refused signature. The request then carries what it
 * carried before thinking was replayed. An assistant turn that held only thinking has nothing
 * left to send and is dropped; consecutive same-role turns are merged by the API.
 */
export const stripThinkingBlocks = <T extends MessageWithContent>(messages: T[]): T[] =>
  messages.flatMap((message) => {
    if (!carriesThinking(message)) return [message];

    const content = (message.content as unknown[]).filter((block) => !isThinkingBlock(block));
    return content.length > 0 ? [{ ...message, content }] : [];
  });

interface SendWithThinkingSignatureRecoveryParams<P extends { messages: MessageWithContent[] }, R> {
  /** Model ids to recognize Claude by: the request model and the logical model. */
  models: (string | undefined)[];
  /** Called with the stripped payload just before it is sent again. */
  onRetry?: (payload: P, error: unknown) => void;
  payload: P;
  send: (payload: P) => Promise<R>;
}

/**
 * Send a Claude Messages request. When Claude refuses a replayed thinking signature, send it
 * once more without any thinking blocks instead of failing the turn: the conversation keeps
 * completing, as it did before thinking was replayed. Any other error, a non-Claude model, or a
 * request without thinking blocks fails as before.
 */
export const sendWithThinkingSignatureRecovery = async <
  P extends { messages: MessageWithContent[] },
  R,
>({
  models,
  onRetry,
  payload,
  send,
}: SendWithThinkingSignatureRecoveryParams<P, R>): Promise<R> => {
  try {
    return await send(payload);
  } catch (error) {
    const isClaude = models.some((model) => !!model && !!parseClaudeModelId(model));
    if (
      !isClaude ||
      !Array.isArray(payload.messages) ||
      !payload.messages.some(carriesThinking) ||
      !isInvalidThinkingSignatureError(error)
    ) {
      throw error;
    }

    const stripped = { ...payload, messages: stripThinkingBlocks(payload.messages) };
    log('replayed thinking refused, retrying without thinking blocks: %s', models.join(' / '));
    onRetry?.(stripped, error);

    return send(stripped);
  }
};
