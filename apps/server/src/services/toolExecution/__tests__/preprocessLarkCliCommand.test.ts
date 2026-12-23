import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  isLarkCliCommand,
  LARK_CLI_PACKAGE,
  LARK_CLI_REAUTHORIZE_MESSAGE,
  preprocessLarkCliCommand,
} from '../preprocessLarkCliCommand';

const AUTH = { accessToken: "u-tok'en", appId: 'cli_app', brand: 'feishu' as const };

describe('isLarkCliCommand', () => {
  it.each([
    'lark-cli base +record-list',
    'timeout 60 lark-cli docs +fetch --doc x',
    "bash -c 'lark-cli contact +get-user'",
    'echo hi && lark-cli --help',
  ])('matches %s', (command) => {
    expect(isLarkCliCommand(command)).toBe(true);
  });

  it.each([
    'ls -la',
    './lark-cli --help',
    '/opt/lark-cli',
    'lark-cli.js',
    'mylark-cli',
    'lh whoami',
  ])('does not match %s', (command) => {
    expect(isLarkCliCommand(command)).toBe(false);
  });
});

describe('preprocessLarkCliCommand', () => {
  it('leaves commands without lark-cli untouched and resolves nothing', async () => {
    const resolveAuth = vi.fn();
    const result = await preprocessLarkCliCommand('ls -la', { resolveAuth });
    expect(result).toEqual({ command: 'ls -la' });
    expect(resolveAuth).not.toHaveBeenCalled();
  });

  it('runs unchanged when Feishu is not connected', async () => {
    const result = await preprocessLarkCliCommand('lark-cli --help', {
      resolveAuth: async () => undefined,
    });
    expect(result).toEqual({ command: 'lark-cli --help' });
  });

  it('asks for reconnection when the connection is unusable', async () => {
    const result = await preprocessLarkCliCommand('lark-cli --help', {
      resolveAuth: async () => null,
    });
    expect(result.error).toBe(LARK_CLI_REAUTHORIZE_MESSAGE);
  });

  it('treats a failing credential lookup as unusable, not as missing', async () => {
    const result = await preprocessLarkCliCommand('lark-cli --help', {
      resolveAuth: async () => {
        throw new Error('db down');
      },
    });
    expect(result.error).toBe(LARK_CLI_REAUTHORIZE_MESSAGE);
  });

  it('never resolves credentials for an Agent Share visitor', async () => {
    const resolveAuth = vi.fn().mockResolvedValue(AUTH);
    const result = await preprocessLarkCliCommand('lark-cli --help', {
      resolveAuth,
      shareVisitorBlocked: true,
    });
    expect(result).toEqual({ command: 'lark-cli --help' });
    expect(resolveAuth).not.toHaveBeenCalled();
  });

  it('writes a wrapper that runs the pinned CLI as the user', async () => {
    const { command } = await preprocessLarkCliCommand('lark-cli --help', {
      resolveAuth: async () => AUTH,
    });
    expect(command).toContain(`exec npx -y ${LARK_CLI_PACKAGE} "$@"`);
    expect(command).toContain(String.raw`LARKSUITE_CLI_USER_ACCESS_TOKEN='u-tok'\''en'`);
    expect(command).toContain('LARKSUITE_CLI_STRICT_MODE=user');
    expect(command).not.toContain('APP_SECRET');
    // Not a valid POSIX function name: dash would reject the whole script.
    expect(command).not.toContain('lark-cli() {');
  });
});

describe('preprocessLarkCliCommand in a shell', () => {
  let binDir: string;

  beforeAll(() => {
    // A fake `npx` that prints what the wrapper handed the CLI.
    binDir = mkdtempSync(path.join(tmpdir(), 'lark-cli-shim-'));
    const npx = path.join(binDir, 'npx');
    writeFileSync(
      npx,
      '#!/bin/sh\nshift 2\necho "app=$LARKSUITE_CLI_APP_ID token=$LARKSUITE_CLI_USER_ACCESS_TOKEN as=$LARKSUITE_CLI_DEFAULT_AS args=$*"\n',
    );
    chmodSync(npx, 0o755);
  });

  afterAll(() => {
    rmSync(binDir, { force: true, recursive: true });
  });

  const run = async (command: string) => {
    const prepared = (await preprocessLarkCliCommand(command, { resolveAuth: async () => AUTH }))
      .command;
    return execFileSync('/bin/sh', ['-c', prepared], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${binDir}:${process.env.PATH}` },
    });
  };

  it('authenticates direct and indirect invocations', async () => {
    expect(await run('lark-cli base +record-list')).toContain(
      "app=cli_app token=u-tok'en as=user args=base +record-list",
    );
    expect(await run(`sh -c 'lark-cli docs +fetch'`)).toContain("token=u-tok'en");
  });

  it('keeps the token out of the command environment', async () => {
    const output = await run(
      'lark-cli --help >/dev/null; echo "leak=$LARKSUITE_CLI_USER_ACCESS_TOKEN"',
    );
    expect(output).toContain('leak=\n');
  });

  it('removes the wrapper once the command ends', async () => {
    const output = await run('lark-cli --help >/dev/null; command -v lark-cli');
    const wrapper = output.trim().split('\n').pop()!;
    expect(wrapper.endsWith('/lark-cli')).toBe(true);
    expect(existsSync(wrapper)).toBe(false);
  });
});

describe('preprocessLarkCliCommand with a preinstalled CLI', () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'lark-cli-preinstalled-'));
    const write = (name: string, body: string) => {
      writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`);
      chmodSync(path.join(dir, name), 0o755);
    };
    write(
      'lark-cli-current',
      'if [ "$1" = --version ]; then echo "lark-cli version 1.0.100"; exit 0; fi\necho "preinstalled token=$LARKSUITE_CLI_USER_ACCESS_TOKEN args=$*"',
    );
    write(
      'lark-cli-old',
      'if [ "$1" = --version ]; then echo "lark-cli version 1.0.99"; exit 0; fi\necho old',
    );
    write('npx', 'echo "npx token=$LARKSUITE_CLI_USER_ACCESS_TOKEN"');
  });

  afterAll(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  const run = async (preinstalledPath: string) => {
    const prepared = (
      await preprocessLarkCliCommand('lark-cli base +table-list', {
        preinstalledPath,
        resolveAuth: async () => AUTH,
      })
    ).command;
    return execFileSync('/bin/sh', ['-c', prepared], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
    });
  };

  it('runs the preinstalled binary when it is the pinned version', async () => {
    expect(await run(path.join(dir, 'lark-cli-current'))).toContain(
      "preinstalled token=u-tok'en args=base +table-list",
    );
  });

  it('falls back to npx for another version or a missing binary', async () => {
    expect(await run(path.join(dir, 'lark-cli-old'))).toContain("npx token=u-tok'en");
    expect(await run(path.join(dir, 'missing'))).toContain("npx token=u-tok'en");
  });
});
