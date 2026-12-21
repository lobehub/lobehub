import { spawn } from 'node:child_process';
import path from 'node:path';

import { z } from 'zod';

// Both sides use the same local checkpoint and preprocessing contract.
export const FRAME_MODEL = 'siglip2-base-patch16-224-fp16-v1';
export const frameEmbeddingSchema = z
  .array(z.number().finite())
  .length(768)
  .refine((values) => Math.abs(values.reduce((sum, n) => sum + n * n, 0) - 1) < 0.001);

interface Request {
  reject: (reason: Error) => void;
  resolve: (vector: number[]) => void;
  timer: NodeJS.Timeout;
}

let worker: ReturnType<typeof startWorker> | undefined;

function startWorker(command: string) {
  const env: Record<string, string | undefined> = {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    VIDEO_FRAME_QUERY_PROTOCOL: 'jsonl',
  };
  const child = spawn(command, [], {
    env: env as NodeJS.ProcessEnv,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const waiting: Request[] = [];
  let idle: NodeJS.Timeout | undefined;
  let output = '';
  const stop = () => {
    clearTimeout(idle);
    if (worker?.child === child) worker = undefined;
    child.kill('SIGKILL');
    for (const item of waiting.splice(0)) {
      clearTimeout(item.timer);
      item.reject(new Error('Frame query worker unavailable'));
    }
  };
  child.on('error', stop);
  child.once('exit', stop);
  child.stdin.on('error', stop);
  child.stdout.on('error', stop);
  child.stdout.setEncoding('utf8').on('data', (data: string) => {
    output += data;
    let end = output.indexOf('\n');
    while (end !== -1) {
      const next = waiting[0];
      if (!next || end > 65536) return stop();
      try {
        next.resolve(frameEmbeddingSchema.parse(JSON.parse(output.slice(0, end))));
      } catch {
        return stop();
      }
      clearTimeout(next.timer);
      waiting.shift();
      output = output.slice(end + 1);
      end = output.indexOf('\n');
    }
    if (output.length > 65536 || (!waiting.length && output)) return stop();
    if (!waiting.length) idle = setTimeout(stop, 30000);
  });
  // The Python loop replies in order. Drop the whole queue on timeout so a
  // late reply can never be attributed to a different request.
  const encode = (query: string) =>
    new Promise<number[]>((resolve, reject) => {
      if (waiting.length >= 4) return reject(new Error('Frame query queue full'));
      clearTimeout(idle);
      waiting.push({ resolve, reject, timer: setTimeout(stop, 5000) });
      child.stdin.write(JSON.stringify(query.slice(0, 2048)) + '\n');
    });
  return { child, command, encode, stop };
}

export const getFrameQueryEncoder = () => {
  const command = process.env.VIDEO_FRAME_EMBEDDING_COMMAND;
  if (!command || !path.isAbsolute(command)) return;
  return async (query: string): Promise<number[]> => {
    if (worker && worker.command !== command) worker.stop();
    worker ??= startWorker(command);
    return worker.encode(query);
  };
};
