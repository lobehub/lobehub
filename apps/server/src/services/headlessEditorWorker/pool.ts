import { Worker } from 'node:worker_threads';

import pMap from 'p-map';

import { AgentDocumentEditRejectedError } from '@/server/services/agentDocuments/editRejectedError';
import type {
  HeadlessEditorJob,
  HeadlessEditorJobResults,
} from '@/server/services/agentDocuments/headlessEditorJobs';

import type { HeadlessEditorWorkerRequest, HeadlessEditorWorkerResponse } from './protocol';
import { HeadlessEditorUnavailableError } from './protocol';

export interface HeadlessEditorPoolOptions {
  /** Jobs a thread runs before it is replaced, so editor state it keeps cannot grow forever. */
  maxJobsPerWorker: number;
  /** Heap limit of one thread; it shares the process memory with the request threads. */
  maxOldGenerationSizeMb: number;
  /** Jobs waiting for a thread beyond this are refused at once. */
  maxQueue: number;
  /** Threads alive at the same time. Each runs one conversion at a time. */
  maxWorkers: number;
  /** Wall time of one job, waiting for a thread included; the thread is terminated past it. */
  timeoutMs: number;
  /** Absolute path of the built worker file. */
  workerPath: string;
}

export const DEFAULT_HEADLESS_EDITOR_POOL_OPTIONS = {
  maxJobsPerWorker: 500,
  // A 100,000-character page builds about 2 MB of editor data; a 730,000-character one 14 MB.
  // The Lexical tree behind it takes several times that.
  maxOldGenerationSizeMb: 1024,
  maxQueue: 64,
  maxWorkers: 2,
  timeoutMs: 30_000,
} as const satisfies Omit<HeadlessEditorPoolOptions, 'workerPath'>;

export interface HeadlessEditorPoolRunOptions {
  /** Overrides the pool's `timeoutMs` for this job. */
  timeoutMs?: number;
}

/**
 * A pool runs the jobs of one worker artifact. The default is the headless editor worker; another
 * artifact (the Loro room worker) passes its own job and result types.
 */
export interface HeadlessEditorPool<
  TJob extends { kind: string } = HeadlessEditorJob,
  TResults = HeadlessEditorJobResults,
> {
  /** Terminates every thread; jobs still running or waiting are rejected. */
  close: () => Promise<void>;
  run: <J extends TJob>(
    job: J,
    options?: HeadlessEditorPoolRunOptions,
  ) => Promise<TResults[J['kind'] & keyof TResults]>;
  stats: () => { busy: number; queued: number; workers: number };
}

/** Environment a thread is given: converting a document needs none of the process credentials. */
const WORKER_ENV_KEYS = ['DEBUG', 'LANG', 'NODE_ENV', 'TZ'] as const;

const buildWorkerEnv = () => {
  const env: Record<string, string> = {};
  for (const key of WORKER_ENV_KEYS) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
};

/** Errors the conversion throws keep their meaning across the thread boundary. */
const toJobError = ({ message, name }: { message: string; name: string }): Error => {
  if (name === 'AgentDocumentEditRejectedError') return new AgentDocumentEditRejectedError(message);
  const error = new Error(message);
  error.name = name;
  return error;
};

interface Job {
  deadline: number;
  reject: (error: Error) => void;
  request: HeadlessEditorWorkerRequest<{ kind: string }>;
  resolve: (value: any) => void;
  timeoutMs: number;
}

interface PoolThread {
  /** The job the thread is running, if any. */
  current?: Job & { timer: NodeJS.Timeout };
  jobs: number;
  /** Set once the thread is on its way out: it takes no further job. */
  retiring: boolean;
  worker: Worker;
}

/**
 * Runs headless editor conversions on long-lived `worker_threads` threads, so a document that
 * takes seconds to convert blocks one of those threads and never the request thread.
 *
 * A thread is started on first use and kept for later jobs (starting one loads the whole editor
 * bundle), and replaced after `maxJobsPerWorker` jobs. A job that runs past its deadline has its
 * thread terminated: synchronous editor code cannot be interrupted any other way. Such a job, a
 * thread that crashes or runs out of memory, and a full queue all reject with
 * `HeadlessEditorUnavailableError`; nothing falls back to the request thread here.
 */
export const createHeadlessEditorPool = <
  TJob extends { kind: string } = HeadlessEditorJob,
  TResults = HeadlessEditorJobResults,
>(
  options: Partial<Omit<HeadlessEditorPoolOptions, 'workerPath'>> &
    Pick<HeadlessEditorPoolOptions, 'workerPath'>,
): HeadlessEditorPool<TJob, TResults> => {
  const config: HeadlessEditorPoolOptions = { ...DEFAULT_HEADLESS_EDITOR_POOL_OPTIONS, ...options };
  const threads = new Set<PoolThread>();
  const queue: Array<Job & { timer: NodeJS.Timeout }> = [];
  let nextId = 0;
  let closed = false;

  const unavailable = (...args: ConstructorParameters<typeof HeadlessEditorUnavailableError>) =>
    new HeadlessEditorUnavailableError(...args);

  /** Stops a thread; resolves once it has exited, so its memory is gone before anyone moves on. */
  const retire = async (thread: PoolThread) => {
    thread.retiring = true;
    await thread.worker.terminate();
  };

  const finish = (thread: PoolThread) => {
    const job = thread.current;
    if (job) clearTimeout(job.timer);
    thread.current = undefined;
    thread.jobs += 1;
    if (thread.jobs >= config.maxJobsPerWorker) void retire(thread);
    return job;
  };

  const spawn = (): PoolThread => {
    const worker = new Worker(config.workerPath, {
      env: buildWorkerEnv(),
      // Keep the parent's loaders (tsx, instrumentation preloads, ...) out of the thread.
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: config.maxOldGenerationSizeMb },
    });
    // An idle thread must not keep the process alive; a running job holds its own timer.
    worker.unref();

    const thread: PoolThread = { jobs: 0, retiring: false, worker };
    let workerError: (Error & { code?: string }) | undefined;

    worker.on('message', (response: HeadlessEditorWorkerResponse) => {
      if (thread.current?.request.id !== response.id) return;
      const job = finish(thread);
      if (!job) return;
      if (response.type === 'result') job.resolve(response.value);
      else job.reject(toJobError(response.error));
      pump();
    });
    worker.on('error', (error: Error & { code?: string }) => {
      workerError ??= error;
    });
    worker.on('exit', (code) => {
      threads.delete(thread);
      const job = thread.current;
      thread.current = undefined;
      if (job) {
        clearTimeout(job.timer);
        job.reject(
          workerError?.code === 'ERR_WORKER_OUT_OF_MEMORY'
            ? unavailable(
                'out_of_memory',
                `Headless editor conversion exceeded the ${config.maxOldGenerationSizeMb}MB worker memory limit`,
                { cause: workerError },
              )
            : unavailable(
                'worker_failed',
                `Headless editor worker exited with code ${code} without a result${workerError ? `: ${workerError.message}` : ''}`,
                { cause: workerError },
              ),
        );
      }
      pump();
    });

    threads.add(thread);
    return thread;
  };

  const dispatch = (thread: PoolThread, job: Job) => {
    const remaining = Math.max(job.deadline - Date.now(), 0);
    const timer = setTimeout(() => {
      if (thread.current?.request.id !== job.request.id) return;
      thread.current = undefined;
      // Settle after the thread has exited: a terminated conversion still holds its memory until then.
      void retire(thread).then(() => {
        job.reject(
          unavailable('timeout', `Headless editor conversion exceeded ${job.timeoutMs}ms`),
        );
      });
    }, remaining);
    thread.current = { ...job, timer };
    thread.worker.postMessage(job.request);
  };

  /** Hands an idle thread (started if there is room) to `job`; false when none is free. */
  const tryStart = (job: Job): boolean => {
    let thread = [...threads].find((t) => !t.current && !t.retiring);
    if (!thread) {
      // A retiring thread keeps its place until it has exited, so a terminated conversion and a
      // fresh one never hold their memory at the same time beyond `maxWorkers`.
      if (threads.size >= config.maxWorkers) return false;
      try {
        thread = spawn();
      } catch (error) {
        job.reject(
          unavailable('start_failed', 'Could not start the headless editor worker', {
            cause: error,
          }),
        );
        return true;
      }
    }
    dispatch(thread, job);
    return true;
  };

  function pump() {
    while (queue.length > 0 && !closed) {
      const next = queue[0];
      if (!tryStart(next)) return;
      queue.shift();
      clearTimeout(next.timer);
    }
  }

  return {
    async close() {
      closed = true;
      for (const waiting of queue.splice(0)) {
        clearTimeout(waiting.timer);
        waiting.reject(unavailable('worker_failed', 'Headless editor pool closed'));
      }
      await pMap([...threads], retire, { concurrency: config.maxWorkers });
    },

    run<J extends TJob>(
      job: J,
      { timeoutMs = config.timeoutMs }: HeadlessEditorPoolRunOptions = {},
    ) {
      return new Promise<TResults[J['kind'] & keyof TResults]>((resolve, reject) => {
        if (closed) return reject(unavailable('worker_failed', 'Headless editor pool closed'));

        nextId += 1;
        const entry: Job = {
          deadline: Date.now() + timeoutMs,
          reject,
          request: { id: nextId, job },
          resolve,
          timeoutMs,
        };

        if (queue.length === 0 && tryStart(entry)) return;

        if (queue.length >= config.maxQueue) {
          return reject(
            unavailable(
              'queue_full',
              `Headless editor is busy: ${queue.length} conversions already waiting`,
            ),
          );
        }

        const waiting = {
          ...entry,
          timer: setTimeout(() => {
            queue.splice(queue.indexOf(waiting), 1);
            reject(
              unavailable(
                'timeout',
                `Headless editor conversion waited ${timeoutMs}ms for a free worker`,
              ),
            );
          }, timeoutMs),
        };
        queue.push(waiting);
      });
    },

    stats: () => ({
      busy: [...threads].filter((thread) => thread.current).length,
      queued: queue.length,
      workers: threads.size,
    }),
  };
};
