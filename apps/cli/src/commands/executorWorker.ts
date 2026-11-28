import { timingSafeEqual } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

import { ExecutorServer, Refusal, StatusCode } from '@lobechat/device-executor';
import type { Command } from 'commander';

import { cliVersion } from '../pkg';
import { loadPty } from '../utils/pty';

interface WorkerOptions {
  root: string[];
  stdio?: boolean;
  tokenEnv: string;
}

/**
 * Internal: `lh executor-worker --stdio` serves this machine as an executor
 * to one control plane over stdin and stdout (RBEP's stdio binding, RBEP §3),
 * for a control plane that launches it itself, such as a developer's own
 * daemon or a conformance suite. Stdout carries frames only; anything human
 * goes to stderr. It is hidden from help.
 *
 * TODO(executor-broker): serving through the device gateway's broker
 * (WebSocket binding, bindings and leases) is the next slice, and is what
 * `lh connect` will use; see the dynamic executor binding spec in needy.
 */
export function registerExecutorWorkerCommand(program: Command) {
  program
    .command('executor-worker', { hidden: true })
    .description('Internal command that serves this machine as an executor')
    .option('--stdio', 'Serve one session on stdin and stdout (the only transport so far)')
    .option(
      '--root <dir>',
      'A directory the control plane may mount; repeatable (default: the home directory)',
      (value: string, previous: string[]) => [...previous, value],
      [] as string[],
    )
    .option(
      '--token-env <name>',
      'Environment variable holding the session token, hex encoded',
      'LOBEHUB_EXECUTOR_TOKEN',
    )
    .action(async (options: WorkerOptions) => {
      if (!options.stdio) {
        process.stderr.write('only --stdio is supported\n');
        process.exitCode = 2;
        return;
      }
      await serveStdio(options);
    });
}

const serveStdio = async (options: WorkerOptions) => {
  // Frames own stdout: send stray console output to stderr.
  console.log = (...args: unknown[]) => console.error(...args);
  console.info = console.log;

  const roots = (options.root.length > 0 ? options.root : [os.homedir()]).map((r) =>
    path.resolve(r),
  );
  const expected = Buffer.from(process.env[options.tokenEnv] ?? '', 'hex');
  delete process.env[options.tokenEnv];

  const server = new ExecutorServer({
    // RBEP §3.1: the token pairs this server with the client that launched it.
    checkToken: (token) =>
      token.length === expected.length &&
      (expected.length === 0 || timingSafeEqual(Buffer.from(token), expected)),
    exec: { loadPty: loadPty as never, termGraceMs: 2000 },
    fs: {
      resolveRoot: (bytes) => {
        const asked = path.resolve(Buffer.from(bytes).toString() || roots[0]);
        const allowed = roots.some((root) => asked === root || asked.startsWith(root + path.sep));
        if (!allowed) throw new Refusal(StatusCode.PERMISSION, `${asked} is not a served root`);
        return asked;
      },
      // A client that launched this process over stdio cannot reconnect to it.
      resumeMs: 0,
    },
    implementation: { name: '@lobehub/cli', version: cliVersion },
  });

  await new Promise<void>((resolve) => {
    const session = server.session({
      end: () => resolve(),
      write: (bytes) => {
        process.stdout.write(bytes);
      },
    });
    process.stdin.on('data', (chunk: Buffer) => session.data(chunk));
    process.stdin.on('end', () => session.transportEnded());
  });
  // Processes the session started are ended by their streams; exit now.
  process.exit(0);
};
