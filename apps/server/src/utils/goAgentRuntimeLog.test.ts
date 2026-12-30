import { Code, ConnectError } from '@connectrpc/connect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { streamInTurn, turnLog, withTurn } from './goAgentRuntimeLog';

const spies = () => ({
  error: vi.spyOn(console, 'error').mockImplementation(() => {}),
  info: vi.spyOn(console, 'info').mockImplementation(() => {}),
  warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
});
let logged: ReturnType<typeof spies>;
const lineOf = (level: keyof typeof logged, index = 0) =>
  JSON.parse(logged[level].mock.calls[index][0] as string);

beforeEach(() => {
  logged = spies();
  vi.stubEnv('AGENT_RUNTIME_DEPLOYMENT_ID', 'd1');
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('turnLog', () => {
  it('writes one line with the fields the Go services have', () => {
    turnLog.warn('Something happened', { operationId: 'op_go_1', step: 2 });
    expect(lineOf('warn')).toMatchObject({
      deployment: 'd1',
      engine: 'go-v1',
      level: 40,
      msg: 'Something happened',
      operationId: 'op_go_1',
      service: 'lobehub-server',
      step: 2,
      version: expect.any(String),
    });
    expect(Date.parse(lineOf('warn').time)).not.toBeNaN();
  });

  it('names the deployment as the Go services do when nobody set one', () => {
    vi.stubEnv('AGENT_RUNTIME_DEPLOYMENT_ID', '');
    turnLog.info('Something happened');
    expect(lineOf('info').deployment).toBe('lobehub');
  });

  it('names the run whose work logs, also in what it leaves running', async () => {
    let later: Promise<void> | undefined;
    withTurn('op_go_1', () => {
      later = Promise.resolve().then(() => turnLog.error('late'));
    });
    await later;
    expect(lineOf('error').operationId).toBe('op_go_1');
    turnLog.error('elsewhere');
    expect(lineOf('error', 1)).not.toHaveProperty('operationId');
  });

  it('names the run in every part of a stream, and ends its producer', async () => {
    const produce = async function* () {
      try {
        turnLog.info('first');
        yield 1;
        turnLog.info('second');
        yield 2;
      } finally {
        turnLog.info('closed');
      }
    };
    for await (const value of streamInTurn('op_go_2', produce())) if (value === 2) break;
    expect(logged.info.mock.calls.map(([text]) => JSON.parse(text as string))).toMatchObject([
      { msg: 'first', operationId: 'op_go_2' },
      { msg: 'second', operationId: 'op_go_2' },
      { msg: 'closed', operationId: 'op_go_2' },
    ]);
  });

  it('says what an error is, never what it quotes', () => {
    const query = new Error('Failed query: insert into messages params: a private sentence', {
      cause: Object.assign(new Error('invalid input syntax for type uuid: "a private sentence"'), {
        code: '22P02',
        name: 'PostgresError',
      }),
    });
    turnLog.error('Cannot answer', { error: query });
    let parse: unknown;
    try {
      JSON.parse('a private sentence');
    } catch (error) {
      parse = error;
    }
    turnLog.error('Cannot parse', { error: parse });
    turnLog.error('Refused', {
      error: new ConnectError('a private sentence', Code.InvalidArgument),
    });
    turnLog.error('Bad link', {
      error: new TypeError('Failed to parse URL from https://s3/x?X-Amz-Signature=private'),
    });
    const text = JSON.stringify(logged.error.mock.calls);
    expect(text).not.toContain('private');
    expect(lineOf('error').error).toMatchObject({
      at: expect.arrayContaining([expect.stringContaining('goAgentRuntimeLog.test.ts')]),
      causes: [{ code: '22P02', name: 'PostgresError' }],
      name: 'Error',
    });
    expect(lineOf('error', 2).error).toMatchObject({ code: 'InvalidArgument' });
  });

  it('keeps what the language says about our code', () => {
    const missing: any = undefined;
    try {
      turnLog.info(missing.field);
    } catch (error) {
      turnLog.error('A mistake', { error });
    }
    expect(lineOf('error').error.message).toContain("reading 'field'");
  });

  it('logs what cannot be written as JSON without its fields', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    turnLog.error('Odd', { circular });
    expect(lineOf('error')).toMatchObject({ level: 50, msg: 'Odd' });
  });
});
