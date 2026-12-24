import { type AgentStreamEvent, LoopAttempts } from '@lobechat/agent-gateway-client';
import type { LoopViewSnapshot } from '@lobechat/types';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

/**
 * Offsets are bytes of UTF-8 within one provider attempt. The REST read can
 * overtake a replay batch, or vice versa. Do not append an older prefix twice.
 */
export class LoopText {
  readonly #attempts: LoopAttempts;
  #bytes = 0;
  #seq = 0;
  #shared?: { messageId: string; text: string };

  /** While the gateway replays, a snapshot may be ahead of the stream. */
  constructor(isReplaying?: () => boolean) {
    this.#attempts = new LoopAttempts(isReplaying);
  }

  /** The request that is shown. */
  get attempt(): string | undefined {
    return this.#attempts.current;
  }

  isPast(attemptId: string): boolean {
    return this.#attempts.isPast(attemptId);
  }

  /** Returns false for a missing prefix. A fresh snapshot must fill the gap. */
  forward(event: AgentStreamEvent, emit: (event: AgentStreamEvent) => void): boolean {
    const { attemptId, chunkType, content, textOffset } = event.data ?? {};
    if (typeof attemptId !== 'string' || !attemptId) {
      emit(event);
      return true;
    }
    if (event.type === 'stream_start') {
      const shown = this.#attempts.current;
      if (!this.#attempts.start(attemptId) || shown === attemptId) return true;
      this.#bytes = 0;
    } else if (this.#attempts.isPast(attemptId)) return true;
    if (event.type === 'stream_chunk' && chunkType === 'text') {
      if (
        attemptId !== this.#attempts.current ||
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

  seed(view: LoopViewSnapshot, emit: (event: AgentStreamEvent) => void) {
    const { attemptId, messageId, operationId, text } = view;
    if (!messageId || !text) return;
    const meta = { operationId, stepIndex: 0, timestamp: Date.now() };
    // Workspace and visitor views never carry the provider attempt. Their
    // authorized snapshots replace a message as a whole, including shorter
    // corrections. The subscription filters stale revisions before this call.
    const owner = view.scope === 'owner';
    if (owner) {
      const shown = this.#attempts.current;
      if (!attemptId || !this.#attempts.see(attemptId)) return;
      if (attemptId !== shown) {
        this.#bytes = 0;
        emit({
          ...meta,
          data: { assistantMessage: { id: messageId }, attemptId },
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
        ...(owner && { attemptId }),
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
