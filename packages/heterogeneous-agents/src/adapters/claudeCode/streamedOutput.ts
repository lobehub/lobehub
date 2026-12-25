import type { StreamChunkData } from '../../types';

/**
 * Whether a `thinking` block is a progress update: words Claude wrote for the
 * user ahead of a tool call, which the API returns as `thinking`, not `text`.
 *
 * CC lists such blocks in `narration_block_indexes`, positions in this frame's
 * own `content`. Without the list, the display mode decides: under `updates`
 * the API leaves reasoning empty, so any thinking text is an update. Under
 * `summarized` only the list tells an update from a reasoning summary.
 *
 * @see https://platform.claude.com/docs/en/build-with-claude/thinking/progress-updates
 */
export const isProgressUpdate = (raw: any, blockIndex: number): boolean =>
  Array.isArray(raw.narration_block_indexes)
    ? raw.narration_block_indexes.includes(blockIndex)
    : raw.thinking_display === 'updates';

/**
 * Main-agent text and reasoning of the messages in flight. Under
 * `--include-partial-messages` CC sends deltas first and then the full block
 * for the SAME message.id; this emits each piece once.
 */
export class ClaudeCodeStreamedOutput {
  /** What the deltas already emitted, keyed by message.id. */
  private readonly streamed = {
    reasoning: new Map<string, string>(),
    text: new Map<string, string>(),
  };

  /** The chunk for a `content_block_delta`, if it can be shown yet. */
  readDelta(raw: any, messageId: string | undefined): StreamChunkData | undefined {
    const delta = raw.event.delta;
    if (delta?.type === 'text_delta' && delta.text) {
      return this.stream('text', delta.text, messageId);
    }
    if (delta?.type !== 'thinking_delta' || !delta.thinking) return;

    // An older CLI reports no display mode, and sends no updates either.
    if (!raw.thinking_display) return this.stream('reasoning', delta.thinking, messageId);
    if (raw.thinking_display === 'updates') return this.stream('text', delta.thinking, messageId);
    // A summary or an update: only the full block says which, and an emitted
    // reasoning chunk cannot be taken back. `readBlocks` emits it whole.
  }

  /**
   * Chunks for the full blocks of an `assistant` frame. If a block is longer
   * than its deltas, only the missing suffix is emitted, so the persisted
   * content does not lose the tail of the message.
   */
  readBlocks(
    messageId: string | undefined,
    full: { reasoning: string; text: string },
  ): StreamChunkData[] {
    const reasoning = this.takeUnstreamed('reasoning', full.reasoning, messageId);
    const text = this.takeUnstreamed('text', full.text, messageId);
    // Emit reasoning before text so the gateway event handler starts the
    // reasoning operation first — matching Claude's natural output order
    // (thinking → response). Without this, batch-mode runs (CLI / sandbox
    // without --include-partial-messages) emit text first, causing the
    // brain icon to appear below the already-rendered text content.
    return [
      ...(reasoning ? [{ chunkType: 'reasoning' as const, reasoning }] : []),
      ...(text ? [{ chunkType: 'text' as const, content: text }] : []),
    ];
  }

  clear(): void {
    this.streamed.reasoning.clear();
    this.streamed.text.clear();
  }

  private stream(
    kind: 'reasoning' | 'text',
    value: string,
    messageId: string | undefined,
  ): StreamChunkData {
    if (messageId) {
      const streamed = this.streamed[kind];
      streamed.set(messageId, `${streamed.get(messageId) ?? ''}${value}`);
    }
    return kind === 'text'
      ? { chunkType: 'text', content: value }
      : { chunkType: 'reasoning', reasoning: value };
  }

  private takeUnstreamed(
    kind: 'reasoning' | 'text',
    full: string,
    messageId: string | undefined,
  ): string {
    if (!full || !messageId) return full;
    const streamed = this.streamed[kind].get(messageId) ?? '';
    this.streamed[kind].delete(messageId);
    return full.startsWith(streamed) ? full.slice(streamed.length) : '';
  }
}
