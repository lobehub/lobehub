import type { AgentStreamEvent } from '@lobechat/agent-gateway-client';
import type { LoopViewSnapshot } from '@lobechat/types';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

/**
 * Offsets are bytes of UTF-8 within one provider attempt. The REST read can
 * overtake a replay batch, or vice versa. Do not append an older prefix twice.
 */
export class LoopText {
  #attempt?: string;
  #bytes = 0;
  #seq = 0;
  #shared?: { messageId: string; text: string };
  #retired = new Set<string>();

  /** Returns false for a missing prefix. A fresh snapshot must fill the gap. */
  forward(event: AgentStreamEvent, emit: (event: AgentStreamEvent) => void): boolean {
    const { attemptId, chunkType, content, textOffset } = event.data ?? {};
    if (typeof attemptId !== 'string' || !attemptId) {
      emit(event);
      return true;
    }
    if (this.#retired.has(attemptId)) return true;
    if (event.type === 'stream_start') {
      if (this.#attempt === attemptId) return true;
      this.#reset(attemptId);
    }
    if (event.type === 'stream_chunk' && chunkType === 'text') {
      if (
        attemptId !== this.#attempt ||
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
      if (!attemptId || this.#retired.has(attemptId)) return;
      if (attemptId !== this.#attempt) {
        this.#reset(attemptId);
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

  #reset(attemptId: string) {
    if (this.#attempt) this.#retired.add(this.#attempt);
    this.#attempt = attemptId;
    this.#bytes = 0;
  }
}
