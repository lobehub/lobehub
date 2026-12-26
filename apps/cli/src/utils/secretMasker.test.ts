import { MASKED_ENV } from '@lobechat/device-control/run-credentials';
import type { AgentStreamEvent } from '@lobechat/heterogeneous-agents/spawn';
import { describe, expect, it } from 'vitest';

import { SecretMasker } from './secretMasker';

const TOKEN = 'ghp_0123456789abcdef';

const event = (type: string, data: unknown) =>
  ({ data, operationId: 'op', stepIndex: 0, timestamp: 0, type }) as AgentStreamEvent;
const text = (content: string) => event('stream_chunk', { chunkType: 'text', content });
const reasoning = (value: string) =>
  event('stream_chunk', { chunkType: 'reasoning', reasoning: value });

const send = (...events: AgentStreamEvent[]) => {
  const masker = new SecretMasker([TOKEN]);
  return [...events.flatMap((item) => masker.push(item)), ...masker.flush()];
};
const said = (events: AgentStreamEvent[]) =>
  events.map(({ data }) => data.content ?? data.reasoning ?? '').join('');

describe('SecretMasker', () => {
  it('masks a value split anywhere across streamed text', () => {
    for (let cut = 1; cut < TOKEN.length; cut++)
      expect(said(send(text(`a ${TOKEN.slice(0, cut)}`), text(`${TOKEN.slice(cut)} b`)))).toBe(
        'a [redacted] b',
      );
    expect(said(send(...[...`a ${TOKEN} b`].map(text)))).toBe('a [redacted] b');
  });

  it('keeps text that only starts like the value, in order', () => {
    expect(said(send(text('see gh'), text('ost')))).toBe('see ghost');
    const events = send(text('run gh'), event('stream_end', {}), text('next'));
    expect(events.map(({ type }) => type)).toEqual([
      'stream_chunk',
      'stream_chunk',
      'stream_end',
      'stream_chunk',
    ]);
    expect(said(send(reasoning('gh'), text('p_')))).toBe('ghp_');
  });

  it('keeps a value whole when a heartbeat or a subagent speaks in the middle of it', () => {
    for (const aside of [
      event('step_complete', { phase: 'operation_heartbeat' }),
      event('stream_chunk', { chunkType: 'text', content: '', subagent: { id: 's' } }),
    ])
      for (let cut = 1; cut < TOKEN.length; cut++)
        expect(said(send(text(TOKEN.slice(0, cut)), aside, text(TOKEN.slice(cut))))).toBe(
          '[redacted]',
        );
  });

  it('masks a value that starts with another, and overlapping ones', () => {
    const masker = new SecretMasker(['secret-a', 'secret-a-longer', 'ababab1']);
    const stream = (value: string) =>
      said([...[...value].flatMap((char) => masker.push(text(char))), ...masker.flush()]);
    expect(stream('x secret-a-longer y')).toBe('x [redacted] y');
    expect(stream('x secret-a-l y secret-a')).toBe('x [redacted]-l y [redacted]');
    expect(stream('ababababab1!')).toBe('abab[redacted]!');
  });

  it('leaves ordinary words and what the pipeline matches by alone', () => {
    const url = 'postgres://user:password@db.example.com/app';
    const env = {
      DATABASE_URL: url,
      GIT_USERNAME: 'github',
      [MASKED_ENV]: 'DATABASE_URL,GIT_USERNAME',
    };
    const data = { apiName: 'github', content: 'It runs on postgres', identifier: 'github' };
    expect(SecretMasker.fromEnv(env)!.mask(data)).toEqual(data);
  });

  it('masks tool arguments and results, escaped or cut off', () => {
    const quoted = 'a"b\nc-long-value';
    const masker = new SecretMasker([TOKEN, quoted]);
    const masked = masker.mask({
      args: JSON.stringify({ command: `echo ${quoted}` }),
      output: [`token=${TOKEN}`, `token=${TOKEN.slice(0, -1)}`],
      size: 3,
    });
    expect(masked).toEqual({
      args: '{"command":"echo [redacted]"}',
      output: ['token=[redacted]', 'token=[redacted]'],
      size: 3,
    });
  });

  it('masks only the variables the run was given', () => {
    const env = { [MASKED_ENV]: 'GITHUB_TOKEN,MISSING', GITHUB_TOKEN: TOKEN, OTHER: 'other-value' };
    expect(SecretMasker.fromEnv(env)?.mask(`${TOKEN} other-value`)).toBe('[redacted] other-value');
    expect(SecretMasker.fromEnv({ GITHUB_TOKEN: TOKEN })).toBeUndefined();
  });
});
