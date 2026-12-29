import { describe, expect, it } from 'vitest';

import { isProgrammaticSession, readTranscriptHead, slimTranscriptRecord } from './records';

describe('slimTranscriptRecord', () => {
  it('drops the copies of a tool result and the image data, and keeps the text', () => {
    const slim = slimTranscriptRecord('claude-code', {
      message: {
        content: [
          {
            content: [
              { source: { data: 'x'.repeat(1000) }, type: 'image' },
              { text: 'seen', type: 'text' },
            ],
            tool_use_id: 't1',
            type: 'tool_result',
          },
        ],
        role: 'user',
      },
      toolUseResult: { stdout: 'x'.repeat(1000) },
      type: 'user',
      uuid: 'u1',
    });
    expect(slim.uuid).toBe('u1');
    expect(slim.message.content[0].content).toEqual([
      { type: 'image' },
      { text: 'seen', type: 'text' },
    ]);
    expect(JSON.stringify(slim).length).toBeLessThan(300);
  });

  it('keeps the links of a record that is not part of the conversation', () => {
    expect(
      slimTranscriptRecord('claude-code', {
        content: 'x',
        parentUuid: 'a',
        type: 'system',
        uuid: 'b',
      }),
    ).toMatchObject({ parentUuid: 'a', type: 'system', uuid: 'b' });
  });

  it('drops the Codex records the parser does not read', () => {
    expect(slimTranscriptRecord('codex', { type: 'world_state' })).toBeUndefined();
    expect(
      slimTranscriptRecord('codex', { payload: { type: 'item_completed' }, type: 'event_msg' }),
    ).toBeUndefined();
    expect(
      slimTranscriptRecord('codex', {
        payload: { encrypted_content: 'x', summary: [], type: 'reasoning' },
        type: 'response_item',
      }).payload,
    ).toEqual({ summary: [], type: 'reasoning' });
  });
});

describe('isProgrammaticSession', () => {
  const claude = (entrypoint?: string) =>
    readTranscriptHead('claude-code', { cwd: '/repo', entrypoint, sessionId: 's', type: 'user' })!;
  const codex = (meta: object) =>
    readTranscriptHead('codex', {
      payload: { cwd: '/repo', id: 's', ...meta },
      type: 'session_meta',
    })!;

  it('tells a person at a terminal from LobeHub runs and scripts', () => {
    expect(isProgrammaticSession(claude())).toBe(false);
    expect(isProgrammaticSession(claude('cli'))).toBe(false);
    expect(isProgrammaticSession(claude('claude-vscode'))).toBe(false);
    expect(isProgrammaticSession(claude('lobehub'))).toBe(true);
    expect(isProgrammaticSession(claude('sdk-cli'))).toBe(true);

    expect(isProgrammaticSession(codex({ originator: 'codex_cli_rs', source: 'cli' }))).toBe(false);
    expect(isProgrammaticSession(codex({ originator: 'codex_vscode', source: 'vscode' }))).toBe(
      false,
    );
    expect(isProgrammaticSession(codex({ originator: 'lobehub-desktop' }))).toBe(true);
    expect(isProgrammaticSession(codex({ originator: 'codex_exec', source: 'exec' }))).toBe(true);
    expect(isProgrammaticSession(codex({ source: { subagent: { thread_spawn: {} } } }))).toBe(true);
  });
});
