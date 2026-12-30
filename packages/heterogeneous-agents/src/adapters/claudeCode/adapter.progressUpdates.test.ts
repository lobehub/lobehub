import { describe, expect, it } from 'vitest';

import { ClaudeCodeAdapter } from './adapter';

type Display = 'summarized' | 'updates';

const init = { model: 'claude-opus-5-6', session_id: 's', subtype: 'init', type: 'system' };

const streamEvent = (event: Record<string, any>, display?: Display) => ({
  event,
  type: 'stream_event',
  ...(display ? { thinking_display: display } : {}),
});

const messageStart = (id: string, display?: Display) =>
  streamEvent({ message: { id, model: 'claude-opus-5-6' }, type: 'message_start' }, display);

const thinkingDelta = (index: number, thinking: string, display?: Display) =>
  streamEvent(
    { delta: { thinking, type: 'thinking_delta' }, index, type: 'content_block_delta' },
    display,
  );

const textDelta = (index: number, text: string) =>
  streamEvent({ delta: { text, type: 'text_delta' }, index, type: 'content_block_delta' });

const assistant = (id: string, block: Record<string, any>, extra: Record<string, any> = {}) => ({
  message: { content: [block], id, model: 'claude-opus-5-6' },
  type: 'assistant',
  ...extra,
});

/** Claude Code indexes narration into the frame's own `content`, one block each. */
const narration = (id: string, thinking: string, display: Display, extra = {}) =>
  assistant(
    id,
    { signature: 'sig', thinking, type: 'thinking' },
    { narration_block_indexes: [0], thinking_display: display, ...extra },
  );

const reasoning = (id: string, thinking: string, display?: Display, extra = {}) =>
  assistant(
    id,
    { signature: 'sig', thinking, type: 'thinking' },
    { ...(display ? { thinking_display: display } : {}), ...extra },
  );

const toolUse = (id: string, toolId: string, extra = {}) =>
  assistant(id, { id: toolId, input: { command: 'ls' }, name: 'Bash', type: 'tool_use' }, extra);

const run = (...raws: any[]) => {
  const adapter = new ClaudeCodeAdapter();
  const events = [init, ...raws].flatMap((raw) => adapter.adapt(raw));
  const chunks = events.filter((event) => event.type === 'stream_chunk').map((event) => event.data);
  const join = (type: string, key: string) =>
    chunks
      .filter((chunk) => chunk.chunkType === type)
      .map((chunk) => chunk[key])
      .join('');
  return {
    chunks,
    newSteps: events.filter((event) => event.type === 'stream_start' && event.data?.newStep),
    reasoning: join('reasoning', 'reasoning'),
    text: join('text', 'content'),
  };
};

describe('ClaudeCodeAdapter progress updates', () => {
  it('streams a progress update as text, once', () => {
    const result = run(
      messageStart('m1', 'updates'),
      thinkingDelta(0, '', 'updates'),
      reasoning('m1', '', 'updates'),
      thinkingDelta(1, '存在 Agent ', 'updates'),
      thinkingDelta(1, '维度。\n\n', 'updates'),
      narration('m1', '存在 Agent 维度。\n\n', 'updates'),
      toolUse('m1', 't1'),
    );

    expect(
      result.chunks.filter((chunk) => chunk.chunkType === 'text').map((chunk) => chunk.content),
    ).toEqual(['存在 Agent ', '维度。\n\n']);
    expect(result.reasoning).toBe('');
  });

  it('keeps a progress update and a text block of the same message in order', () => {
    const result = run(
      messageStart('m1', 'updates'),
      thinkingDelta(0, 'Checking.\n\n', 'updates'),
      narration('m1', 'Checking.\n\n', 'updates'),
      textDelta(1, 'Done.'),
      assistant('m1', { text: 'Done.', type: 'text' }),
    );

    expect(result.text).toBe('Checking.\n\nDone.');
    expect(result.reasoning).toBe('');
  });

  it('separates the update from the reasoning summary when summaries are on', () => {
    const result = run(
      messageStart('m1', 'summarized'),
      thinkingDelta(0, "I'm working it out.\n\n", 'summarized'),
      reasoning('m1', "I'm working it out.\n\n", 'summarized'),
      thinkingDelta(1, 'Next I read m2.ts.\n\n', 'summarized'),
      narration('m1', 'Next I read m2.ts.\n\n', 'summarized'),
      toolUse('m1', 't1'),
    );

    expect(result.reasoning).toBe("I'm working it out.\n\n");
    expect(result.text).toBe('Next I read m2.ts.\n\n');
  });

  it('reads updates without partial messages', () => {
    const result = run(
      reasoning('m1', 'Summary.', 'summarized'),
      narration('m1', 'Reading a file.', 'summarized'),
      toolUse('m1', 't1'),
    );

    expect(result.reasoning).toBe('Summary.');
    expect(result.text).toBe('Reading a file.');
  });

  it('falls back to the display mode when the frame lists no narration', () => {
    const result = run(reasoning('m1', 'Reading a file.', 'updates'));

    expect(result.text).toBe('Reading a file.');
    expect(result.reasoning).toBe('');
  });

  it('keeps thinking as reasoning for a CLI that reports neither field', () => {
    const result = run(
      messageStart('m1'),
      thinkingDelta(0, 'Let me '),
      thinkingDelta(0, 'think.'),
      reasoning('m1', 'Let me think.'),
    );

    expect(result.reasoning).toBe('Let me think.');
    expect(result.text).toBe('');
  });

  it('does not split the step for an update between two tool calls of one message', () => {
    const result = run(
      messageStart('m1', 'updates'),
      thinkingDelta(0, 'First.', 'updates'),
      narration('m1', 'First.', 'updates'),
      toolUse('m1', 't1'),
      thinkingDelta(2, 'Second.', 'updates'),
      narration('m1', 'Second.', 'updates'),
      toolUse('m1', 't2'),
    );

    expect(result.newSteps).toEqual([]);
    expect(result.text).toBe('First.Second.');
  });

  it('routes a subagent update to the subagent text', () => {
    const extra = { parent_tool_use_id: 'parent' };
    const { chunks } = run(
      toolUse('m0', 'parent'),
      reasoning('sub', 'Summary.', 'summarized', extra),
      narration('sub', 'Reading a file.', 'summarized', extra),
    );

    expect(chunks.filter((chunk) => chunk.subagent)).toEqual([
      expect.objectContaining({ chunkType: 'reasoning', reasoning: 'Summary.' }),
      expect.objectContaining({ chunkType: 'text', content: 'Reading a file.' }),
    ]);
  });
});
