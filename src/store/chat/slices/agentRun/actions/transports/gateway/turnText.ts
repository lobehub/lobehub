import { type AgentStreamEvent, LlmCalls } from '@lobechat/agent-gateway-client';
import type { TurnViewSnapshot } from '@lobechat/types';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

/**
 * Offsets are bytes of UTF-8 within one model request. The REST read can
 * overtake a replay batch, or vice versa. Do not append an older prefix twice.
 */
export class TurnText {
  readonly #calls: LlmCalls;
  #bytes = 0;
  #seq = 0;
  #shared?: { messageId: string; text: string };

  /** While the gateway replays, a snapshot may be ahead of the stream. */
  constructor(isReplaying?: () => boolean) {
    this.#calls = new LlmCalls(isReplaying);
  }

  /** The request that is shown. */
  get llmCallId(): string | undefined {
    return this.#calls.current;
  }

  isPast(llmCallId: string): boolean {
    return this.#calls.isPast(llmCallId);
  }

  /** Returns false for a missing prefix. A fresh snapshot must fill the gap. */
  forward(event: AgentStreamEvent, emit: (event: AgentStreamEvent) => void): boolean {
    const { llmCallId, chunkType, content, textOffset } = event.data ?? {};
    if (typeof llmCallId !== 'string' || !llmCallId) {
      emit(event);
      return true;
    }
    if (event.type === 'stream_start') {
      const shown = this.#calls.current;
      if (!this.#calls.start(llmCallId) || shown === llmCallId) return true;
      this.#bytes = 0;
    } else if (this.#calls.isPast(llmCallId)) return true;
    if (event.type === 'stream_chunk' && chunkType === 'text') {
      if (
        llmCallId !== this.#calls.current ||
        !Number.isSafeInteger(textOffset) ||
        textOffset < 0 ||
        textOffset > this.#bytes ||
        typeof content !== 'string' ||
        /[\uD800-\uDFFF]/u.test(content)
      )
        return false;
      const bytes = encoder.encode(content);
      if (textOffset + bytes.length <= this.#bytes) return true;
      if (textOffset < this.#bytes) {
        // A splice starting on a UTF-8 continuation byte is corrupt. Repair
        // from an authorized snapshot instead of advancing past a replacement.
        const skip = this.#bytes - textOffset;
        if ((bytes[skip] & 0xc0) === 0x80) return false;
        const suffix = decoder.decode(bytes.subarray(skip));
        event = { ...event, data: { ...event.data, content: suffix } };
      }
      this.#bytes = textOffset + bytes.length;
    }
    emit(event);
    return true;
  }

  seed(view: TurnViewSnapshot, emit: (event: AgentStreamEvent) => void) {
    const { llmCallId, messageId, operationId, text } = view;
    if (!messageId || !text) return;
    // It is not from any moment of the stream.
    const meta = { operationId, stepIndex: 0, timestamp: 0 };
    // Workspace and visitor views never carry the model request. Their
    // authorized snapshots replace a message as a whole, including shorter
    // corrections. The subscription filters stale revisions before this call.
    const owner = view.scope === 'owner';
    if (owner) {
      const shown = this.#calls.current;
      if (!llmCallId || !this.#calls.see(llmCallId)) return;
      if (llmCallId !== shown) {
        this.#bytes = 0;
        emit({
          ...meta,
          data: { assistantMessage: { id: messageId }, llmCallId },
          type: 'stream_start',
        });
      }
      const bytes = encoder.encode(text).length;
      if (bytes <= this.#bytes) return;
      this.#bytes = bytes;
    } else {
      if (this.#shared?.messageId !== messageId) {
        emit({ ...meta, data: { assistantMessage: { id: messageId } }, type: 'stream_start' });
      } else if (this.#shared.text === text) return;
      this.#shared = { messageId, text };
    }
    emit({
      ...meta,
      data: {
        ...(owner && { llmCallId }),
        chunkType: 'text',
        content: text,
        messageId,
        snapshotMode: 'replace',
        snapshotSeq: ++this.#seq,
      },
      type: 'stream_chunk',
    });
  }
}
