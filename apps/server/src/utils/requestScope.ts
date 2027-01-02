import { AsyncLocalStorage } from 'node:async_hooks';

import { parse } from 'cookie';
import type { MiddlewareHandler } from 'hono';

export type AfterTask = Promise<unknown> | (() => unknown | Promise<unknown>);

interface QueuedAfterTask {
  origin?: Error;
  task: AfterTask;
}

interface RequestScope {
  afterTasks: QueuedAfterTask[];
  flushed: boolean;
  /** See {@link expectLongRequest}. */
  long?: boolean;
  /** Runs something in the async context the request came in. */
  outside: <T>(fn: () => T) => T;
  request: Request;
}

const storage = new AsyncLocalStorage<RequestScope>();

const currentRequest = (api: string) => {
  const scope = storage.getStore();
  if (!scope) throw new Error(`\`${api}\` was called outside a request scope`);
  return scope.request;
};

export const requestHeaders = (): Headers => new Headers(currentRequest('requestHeaders').headers);

export const requestCookies = (): Map<string, string> => {
  const cookies = new Map<string, string>();
  const header = currentRequest('requestCookies').headers.get('cookie') ?? '';
  for (const [name, value] of Object.entries(parse(header))) {
    if (value !== undefined) cookies.set(name, value);
  }
  return cookies;
};

export const runWithRequestScope = <T>(request: Request, fn: () => T): T =>
  storage.run(
    { afterTasks: [], flushed: false, outside: AsyncLocalStorage.snapshot(), request },
    fn,
  );

const pendingAfterTasks = new Set<Promise<void>>();
let queuedAfterTasks = 0;
let completedAfterTasks = 0;
let failedAfterTasks = 0;

export interface AfterTaskStats {
  completed: number;
  failed: number;
  queued: number;
  running: number;
}

export const afterTaskStats = (): AfterTaskStats => ({
  completed: completedAfterTasks,
  failed: failedAfterTasks,
  queued: queuedAfterTasks,
  running: pendingAfterTasks.size,
});

// A failing database or Redis call often carries no application frame in its own stack, so the
// call site is captured when the task is scheduled. V8 only formats it if the task fails.
export const captureAfterTaskOrigin = (scheduler: (...args: any[]) => unknown): Error => {
  const origin = {} as Error;
  Error.captureStackTrace(origin, scheduler);
  return origin;
};

const describeOrigin = (origin: Error | undefined) =>
  origin?.stack
    ?.split('\n')
    .slice(1, 4)
    .map((frame) => frame.trim())
    .join(' <- ');

export const reportAfterTaskFailure = (error: unknown, origin?: Error) => {
  failedAfterTasks += 1;
  const scheduledAt = describeOrigin(origin);
  console.error(
    `[after] after() task failed${scheduledAt ? ` (scheduled ${scheduledAt})` : ''}:`,
    error,
  );
};

const runAfterTask = (task: AfterTask, origin?: Error) => {
  const pending: Promise<void> = Promise.resolve()
    .then(() => (typeof task === 'function' ? task() : task))
    .then(
      () => {},
      (error) => reportAfterTaskFailure(error, origin),
    )
    .finally(() => {
      completedAfterTasks += 1;
      pendingAfterTasks.delete(pending);
    });
  pendingAfterTasks.add(pending);

  return pending;
};

export const afterResponse = (
  task: AfterTask,
  origin: Error = captureAfterTaskOrigin(afterResponse),
): void => {
  const scope = storage.getStore();
  // A promise is already running: queuing it behind the response would hide it from the shutdown
  // drain while its handler still awaits it after the client left.
  if (scope && !scope.flushed && typeof task === 'function') {
    scope.afterTasks.push({ origin, task });
    queuedAfterTasks += 1;
    return;
  }

  void runAfterTask(task, origin);
};

/**
 * Says that the current request goes on for long after what it starts, such as one that works
 * through a list. Only matters to work that asks for it, see `afterUnscoped`.
 */
export const expectLongRequest = (): void => {
  const scope = storage.getStore();
  if (scope) scope.long = true;
};

export const isLongRequest = (): boolean => !!storage.getStore()?.long;

/**
 * Starts a task now, next to the request, and waits for it at shutdown like for any other. It runs
 * in the async context that tasks have after the response: nothing the request set up applies.
 */
export const besideResponse = (
  task: () => unknown | Promise<unknown>,
  origin: Error = captureAfterTaskOrigin(besideResponse),
): void => {
  const start = () => void runAfterTask(task, origin);
  const scope = storage.getStore();
  if (scope) scope.outside(start);
  else start();
};

export const drainAfterTasks = async () => {
  while (pendingAfterTasks.size > 0) await Promise.allSettled(pendingAfterTasks);
};

const flush = (scope: RequestScope) => {
  if (scope.flushed) return;
  scope.flushed = true;
  for (const { origin, task } of scope.afterTasks.splice(0)) {
    queuedAfterTasks -= 1;
    void runAfterTask(task, origin);
  }
};

const flushWhenBodyEnds = (body: ReadableStream<Uint8Array>, scope: RequestScope) => {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    cancel: async (reason) => {
      try {
        await reader.cancel(reason);
      } finally {
        flush(scope);
      }
    },
    pull: async (controller) => {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          flush(scope);
          return;
        }
        controller.enqueue(value);
      } catch (error) {
        controller.error(error);
        flush(scope);
      }
    },
  });
};

export const requestScope = (): MiddlewareHandler => async (c, next) => {
  const scope: RequestScope = {
    afterTasks: [],
    flushed: false,
    outside: AsyncLocalStorage.snapshot(),
    request: c.req.raw,
  };

  await storage.run(scope, next);

  const body = c.res.body;
  if (!body) {
    setImmediate(() => flush(scope));
    return;
  }

  c.res = new Response(flushWhenBodyEnds(body, scope), c.res);
};
