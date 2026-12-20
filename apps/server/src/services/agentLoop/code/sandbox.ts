import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';

import { z } from 'zod';

import { sandboxBootstrap } from './process';

const framing = z.union([
  z.object({ tool: z.string().min(1).max(512), args: z.string().max(32768) }).strict(),
  z.object({ output: z.string().max(32768) }).strict(),
]);
export type SandboxProxy = (
  tool: string,
  args: string,
  position: number,
  signal: AbortSignal,
) => Promise<{ success: boolean; content: string }>;
const unavailable = () => new Error('Code execution did not complete.');
const resolve = createRequire(import.meta.url);
export async function runSandbox(
  source: string,
  names: string[],
  dispatch: SandboxProxy,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (!source || Buffer.byteLength(source) > 16 * 1024 || !names.length || names.length > 128)
    throw unavailable();
  // Keep the supervisor independent from the guest's instruction interrupt.
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  const child = spawn(
    process.execPath,
    ['--max-old-space-size=64', '--eval', sandboxBootstrap, resolve.resolve('quickjs-emscripten')],
    {
      env: Object.create(null) as NodeJS.ProcessEnv,
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    },
  );
  const stop = () => {
    if (child.exitCode === null) child.kill('SIGKILL');
  };
  timeout.addEventListener('abort', stop, { once: true });
  const exit = new Promise<void>((resolve) => {
    child.once('close', () => resolve());
    child.once('error', stop);
    child.stdin.once('error', stop);
  });
  const lines = createInterface({ input: child.stdout });
  try {
    child.stdin.write(JSON.stringify({ source, names }) + '\n');
    let index = 0;
    for await (const line of lines) {
      timeout.throwIfAborted();
      const frame = framing.parse(JSON.parse(line));
      if ('output' in frame) {
        if (Buffer.byteLength(frame.output) > 32 * 1024) throw unavailable();
        return frame.output;
      }
      if (!names.includes(frame.tool) || ++index > 8 || Buffer.byteLength(frame.args) > 32 * 1024)
        throw unavailable();
      const result = await dispatch(frame.tool, frame.args, index, timeout);
      timeout.throwIfAborted();
      const visible = JSON.stringify({ success: result.success, content: result.content });
      if (Buffer.byteLength(visible) > 64 * 1024) throw unavailable();
      child.stdin.write(visible + '\n');
    }
    throw unavailable();
  } finally {
    timeout.removeEventListener('abort', stop);
    lines.close();
    stop();
    await exit;
  }
}
