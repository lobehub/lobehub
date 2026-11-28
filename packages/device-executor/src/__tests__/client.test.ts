import { mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { ClientSession, createRootResolver, ExecutorServer, Refusal, StatusCode } from '../index';

describe('ClientSession and hardening', () => {
  it('runs a command over the WebSocket message binding with stdin and exit code', async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), 'rbep-client-'));
    try {
      const token = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
      const server = new ExecutorServer({
        checkToken: (got) => Buffer.from(got).equals(Buffer.from(token)),
        exec: { termGraceMs: 500 },
        fs: { resolveRoot: createRootResolver([tmp]), resumeMs: 0 },
        implementation: { name: 'test-server', version: '1.0' },
      });

      let clientEnded = false;
      let serverEnded = false;
      const peer: { client?: ClientSession; server?: ReturnType<ExecutorServer['session']> } = {};
      peer.server = server.session({
        end: () => {
          serverEnded = true;
          peer.client?.transportEnded();
        },
        write: (bytes) => {
          // Simulate WebSocket binary message delivery
          queueMicrotask(() => peer.client?.message(bytes));
        },
      });
      const clientSession = new ClientSession({
        capabilities: ['exec', 'exec.pgroup', 'exec.signals.posix', 'fs'],
        end: () => {
          clientEnded = true;
          peer.server?.transportEnded();
        },
        implementation: { name: 'test-client', version: '1.0' },
        token,
        write: (bytes) => {
          queueMicrotask(() => peer.server?.message(bytes));
        },
      });
      peer.client = clientSession;

      const welcome = await clientSession.connect();
      expect(welcome.version?.major).toBe(1);
      expect(welcome.capabilities).toContain('exec');

      let stdout = '';
      let exitCode: number | undefined;
      const done = new Promise<void>((resolve) => {
        const handle = clientSession.openExec(
          {
            argv: ['/bin/sh', '-c', 'read line; echo "got:$line"'],
            clearEnv: false,
            cwd: tmp,
            env: {},
            noStdin: false,
          },
          {
            onClose: () => resolve(),
            onOutput: (out) => {
              if (out.body.case === 'stdout') {
                stdout += Buffer.from(out.body.value).toString();
              } else if (out.body.case === 'exited' && out.body.value.status.case === 'code') {
                exitCode = out.body.value.status.value;
              }
            },
          },
        );
        void handle.sendStdin(Buffer.from('hello-rbep\n')).then(() => handle.sendStdinEof());
      });

      await done;
      expect(stdout.trim()).toBe('got:hello-rbep');
      expect(exitCode).toBe(0);

      clientSession.close(StatusCode.OK, 'done');
      expect(clientEnded).toBe(true);
      expect(serverEnded).toBe(true);
    } finally {
      rmSync(tmp, { force: true, recursive: true });
    }
  });

  it('rejects symlink escapes in createRootResolver', () => {
    const allowed = mkdtempSync(path.join(os.tmpdir(), 'rbep-allowed-'));
    const outside = mkdtempSync(path.join(os.tmpdir(), 'rbep-outside-'));
    try {
      const link = path.join(allowed, 'escape');
      symlinkSync(outside, link);
      const resolveRoot = createRootResolver([allowed]);

      expect(resolveRoot(Buffer.from(allowed), false)).toBe(realpathSync(allowed));
      expect(() => resolveRoot(Buffer.from(link), false)).toThrow(Refusal);
    } finally {
      rmSync(allowed, { force: true, recursive: true });
      rmSync(outside, { force: true, recursive: true });
    }
  });
});
