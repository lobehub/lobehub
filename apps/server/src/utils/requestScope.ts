import { AsyncLocalStorage } from 'node:async_hooks';

import { parse } from 'cookie';
import type { MiddlewareHandler } from 'hono';

export type AfterTask = Promise<unknown> | (() => unknown | Promise<unknown>);

interface RequestScope {
  afterTasks: AfterTask[];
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
  storage.run({ afterTasks: [], request }, fn);

const pendingAfterTasks = new Set<Promise<void>>();

const runAfterTask = (task: AfterTask) => {
  const pending: Promise<void> = Promise.resolve()
    .then(() => (typeof task === 'function' ? task() : task))
    .then(
      () => {},
      (error) => {
        console.error('[request-scope] after-response task failed:', error);
      },
    )
    .finally(() => pendingAfterTasks.delete(pending));
  pendingAfterTasks.add(pending);

  return pending;
};

export const afterResponse = (task: AfterTask): void => {
  const scope = storage.getStore();
  if (scope) {
    scope.afterTasks.push(task);
    return;
  }

  void runAfterTask(task);
};

export const drainAfterTasks = async () => {
  while (pendingAfterTasks.size > 0) await Promise.allSettled(pendingAfterTasks);
};

export const requestScope = (): MiddlewareHandler => async (c, next) => {
  const scope: RequestScope = { afterTasks: [], request: c.req.raw };

  await storage.run(scope, next);

  if (scope.afterTasks.length > 0) {
    const tasks = scope.afterTasks;
    setImmediate(() => {
      for (const task of tasks) void runAfterTask(task);
    });
  }
};
