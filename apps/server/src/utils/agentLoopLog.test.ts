import { Code, ConnectError } from '@connectrpc/connect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loopLog, streamInLoopRun, withLoopRun } from './agentLoopLog';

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

describe('loopLog', () => {
  it('writes one line with the fields the Go services have', () => {
    loopLog.warn('Something happened', { operationId: 'op_go_1', step: 2 });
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
    loopLog.info('Something happened');
    expect(lineOf('info').deployment).toBe('lobehub');
  });

  it('names the run whose work logs, also in what it leaves running', async () => {
    let later: Promise<void> | undefined;
    withLoopRun('op_go_1', () => {
      later = Promise.resolve().then(() => loopLog.error('late'));
    });
    await later;
    expect(lineOf('error').operationId).toBe('op_go_1');
    loopLog.error('elsewhere');
    expect(lineOf('error', 1)).not.toHaveProperty('operationId');
  });

  it('names the run in every part of a stream, and ends its producer', async () => {
    const produce = async function* () {
      try {
        loopLog.info('first');
        yield 1;
        loopLog.info('second');
        yield 2;
      } finally {
        loopLog.info('closed');
      }
    };
    for await (const value of streamInLoopRun('op_go_2', produce())) if (value === 2) break;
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
    loopLog.error('Cannot answer', { error: query });
    let parse: unknown;
    try {
      JSON.parse('a private sentence');
    } catch (error) {
      parse = error;
    }
    loopLog.error('Cannot parse', { error: parse });
    loopLog.error('Refused', {
      error: new ConnectError('a private sentence', Code.InvalidArgument),
    });
    loopLog.error('Bad link', {
      error: new TypeError('Failed to parse URL from https://s3/x?X-Amz-Signature=private'),
    });
    const text = JSON.stringify(logged.error.mock.calls);
    expect(text).not.toContain('private');
    expect(lineOf('error').error).toMatchObject({
      at: expect.arrayContaining([expect.stringContaining('agentLoopLog.test.ts')]),
      causes: [{ code: '22P02', name: 'PostgresError' }],
      name: 'Error',
    });
    expect(lineOf('error', 2).error).toMatchObject({ code: 'InvalidArgument' });
  });

  it('keeps what the language says about our code', () => {
    const missing: any = undefined;
    try {
      loopLog.info(missing.field);
    } catch (error) {
      loopLog.error('A mistake', { error });
    }
    expect(lineOf('error').error.message).toContain("reading 'field'");
  });

  it('logs what cannot be written as JSON without its fields', () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    loopLog.error('Odd', { loop });
    expect(lineOf('error')).toMatchObject({ level: 50, msg: 'Odd' });
  });
});
