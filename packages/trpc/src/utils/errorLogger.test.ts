import { inspect } from 'node:util';

import { TRPCError } from '@trpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTRPCErrorLogger, markSilentTRPCErrorLog } from './errorLogger';

describe('createTRPCErrorLogger', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs errors with the endpoint scope', () => {
    const onError = createTRPCErrorLogger('mobile');
    const error = new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'boom' });

    onError({ error, path: 'aiChat.outputJSON', type: 'mutation' });

    expect(console.info).toHaveBeenCalledWith(
      'Error in tRPC handler (mobile) on path: aiChat.outputJSON, type: mutation',
    );
    expect(console.error).toHaveBeenCalledWith(error);
  });

  it('skips UNAUTHORIZED errors', () => {
    const onError = createTRPCErrorLogger('lambda');
    const error = new TRPCError({ code: 'UNAUTHORIZED' });

    onError({ error, path: 'agent.getAgentConfig', type: 'query' });

    expect(console.info).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it('skips errors whose cause was marked via markSilentTRPCErrorLog', () => {
    const onError = createTRPCErrorLogger('lambda');
    const cause = new Error('rate limited');
    markSilentTRPCErrorLog(cause);
    const error = new TRPCError({ cause, code: 'TOO_MANY_REQUESTS', message: 'rate limited' });

    onError({ error, path: 'aiChat.outputJSON', type: 'mutation' });

    expect(console.info).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it('logs a 4xx business error as one warn line, without the cause', () => {
    const onError = createTRPCErrorLogger('lambda');
    // The cause of a 4xx can carry user content (a Drizzle error keeps the bound
    // values of the statement); only the code and the server-authored message
    // are written.
    const cause = Object.assign(new Error('Failed query: insert ...'), {
      params: ['user secret message'],
    });
    const error = new TRPCError({
      cause,
      code: 'CONFLICT',
      message: 'operation is not the parked owner of this topic',
    });

    onError({ error, path: 'aiAgent.stopPendingApproval', type: 'mutation' });

    expect(console.error).not.toHaveBeenCalled();
    expect(console.info).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledTimes(1);
    expect(console.warn).toHaveBeenCalledWith(
      '[trpc] 4xx (lambda) on path: aiAgent.stopPendingApproval, type: mutation, code: CONFLICT (409): operation is not the parked owner of this topic',
    );
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('user secret message');
  });

  it('truncates a long 4xx message', () => {
    const onError = createTRPCErrorLogger('lambda');
    const error = new TRPCError({ code: 'BAD_REQUEST', message: 'x'.repeat(1000) });

    onError({ error, path: 'file.createFile', type: 'mutation' });

    const [line] = vi.mocked(console.warn).mock.calls[0] as [string];
    expect(line.length).toBeLessThan(500);
    expect(line.endsWith('…')).toBe(true);
  });

  it('keeps logging 5xx errors in full at error level', () => {
    const onError = createTRPCErrorLogger('lambda');
    const error = new TRPCError({ cause: new Error('db down'), code: 'INTERNAL_SERVER_ERROR' });

    onError({ error, path: 'file.createFile', type: 'mutation' });

    expect(console.warn).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(error);
  });

  it('logs a failed query without its bound values', () => {
    const onError = createTRPCErrorLogger('lambda');
    const cause = Object.assign(
      new Error('Failed query: insert ...\nparams: user secret message'),
      {
        params: ['user secret message'],
        query: 'insert ...',
      },
    );
    const error = new TRPCError({ cause, code: 'INTERNAL_SERVER_ERROR', message: 'ref: db_1' });

    onError({ error, path: 'topic.importHeteroSessions', type: 'mutation' });

    const printed = inspect(vi.mocked(console.error).mock.calls[0][0]);
    expect(printed).toContain('Failed query: insert ...');
    expect(printed).not.toContain('user secret message');
  });
});
