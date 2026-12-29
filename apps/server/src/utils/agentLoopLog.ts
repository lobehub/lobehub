/**
 * Log lines about turns of the Go engine, as single-line JSON like those of the Go services
 * (`go/internal/observe`): the same `level` numbers, `engine` and `operationId`, so one search for the id of
 * a run finds what the worker, this server and the gateway did for it.
 *
 * A line never has the text of a conversation, a credential or a signed link. The message of an
 * error can quote any of them (a failed query lists its parameters, a parser what it could not
 * read), so a line names the error by its class, code and place in the code instead.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

import { Code, ConnectError } from '@connectrpc/connect';
import { CURRENT_VERSION } from '@lobechat/const';

import { deploymentId } from '@/server/modules/AgentLoop/deploymentId';

import { isOperationSampled } from './agentLoopObservation/stepLog';

export interface LoopLogFields {
  [name: string]: unknown;
  error?: unknown;
  operationId?: string;
}

const levels = { error: 50, info: 30, warn: 40 } as const;

const run = new AsyncLocalStorage<string>();

/** Lines logged by `work`, and by what it leaves running, name this run. */
export const withLoopRun = <T>(operationId: string, work: () => T): T => run.run(operationId, work);

/** The same for a stream: its producer runs when somebody asks for the next item. */
export async function* streamInLoopRun<T>(operationId: string, source: AsyncGenerator<T>) {
  let ended = false;
  try {
    while (true) {
      const next = await run.run(operationId, () => source.next());
      if (next.done) {
        ended = true;
        return;
      }
      yield next.value;
    }
  } catch (error) {
    ended = true;
    throw error;
  } finally {
    if (!ended) await run.run(operationId, () => source.return(undefined));
  }
}

/** What the language says about our code. Other messages can quote what somebody wrote. */
const ownMessage =
  /^(?:Cannot (?:read|set) properties of (?:null|undefined)|[\w$.]+ is not (?:a constructor|a function|defined|iterable)\b)/;

const codeOf = (error: Error) => {
  if (error instanceof ConnectError) return Code[error.code];
  const { code } = error as { code?: unknown };
  // A database code, a Node.js code or one of ours, all short words.
  return (typeof code === 'string' && /^\w{1,64}$/.test(code)) || typeof code === 'number'
    ? code
    : undefined;
};

/** What a log may say about an error. */
export const describeError = (error: unknown): Record<string, unknown> => {
  if (!(error instanceof Error)) return { name: typeof error };
  const causes: Record<string, unknown>[] = [];
  let cause = error.cause;
  for (let depth = 0; cause instanceof Error && depth < 4; depth++) {
    causes.push({ code: codeOf(cause), name: cause.name });
    cause = cause.cause;
  }
  // The first lines of a stack repeat the message, which can have several itself.
  const at = (error.stack ?? '')
    .split('\n')
    .filter((line) => /^\s+at \S.*:\d+:\d+\)?$/.test(line))
    .slice(0, 5)
    .map((line) => line.trim().slice(3));
  return {
    at,
    code: codeOf(error),
    name: error.name,
    ...(causes.length > 0 && { causes }),
    ...(ownMessage.test(error.message) && { message: error.message.slice(0, 200) }),
  };
};

const write = (level: keyof typeof levels, msg: string, { error, ...fields }: LoopLogFields) => {
  try {
    const line = JSON.stringify({
      level: levels[level],
      time: new Date().toISOString(),
      msg,
      deployment: deploymentId(),
      engine: 'go-v1',
      operationId: run.getStore(),
      service: 'lobehub-server',
      version: CURRENT_VERSION,
      ...fields,
      ...(error !== undefined && { error: describeError(error) }),
    });
    console[level](line);
  } catch {
    console[level](JSON.stringify({ level: levels[level], engine: 'go-v1', msg }));
  }
};

export const loopLog = {
  error: (msg: string, fields: LoopLogFields = {}) => write('error', msg, fields),
  info: (msg: string, fields: LoopLogFields = {}) => write('info', msg, fields),
  /** For what happens many times in a run: follows `AGENT_RUNTIME_LOG_SAMPLE_RATE`. */
  sampled: (msg: string, fields: LoopLogFields & { operationId: string }) => {
    if (isOperationSampled(fields.operationId)) write('info', msg, fields);
  },
  warn: (msg: string, fields: LoopLogFields = {}) => write('warn', msg, fields),
};
