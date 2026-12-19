import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

import { z } from 'zod';

// Both sides use the same local checkpoint and preprocessing contract.
export const FRAME_MODEL = 'siglip2-base-patch16-224-fp16-v1';
export const frameEmbeddingSchema = z
  .array(z.number().finite())
  .length(768)
  .refine((values) => Math.abs(values.reduce((sum, n) => sum + n * n, 0) - 1) < 0.001);

export const getFrameQueryEncoder = () => {
  const command = process.env.VIDEO_FRAME_EMBEDDING_COMMAND;
  if (!command || !path.isAbsolute(command)) return;

  return async (query: string) => {
    const env: Record<string, string | undefined> = {
      HOME: process.env.HOME,
      PATH: process.env.PATH,
    };
    const task = promisify(execFile)(command, [], {
      env: env as NodeJS.ProcessEnv,
      killSignal: 'SIGKILL',
      maxBuffer: 64 * 1024,
      timeout: 5000,
    });
    // Keep the query out of process listings. A failed launch can close stdin early.
    task.child.stdin?.on('error', () => {}).end(query.slice(0, 2048));
    const { stdout } = await task;
    return frameEmbeddingSchema.parse(JSON.parse(stdout));
  };
};
