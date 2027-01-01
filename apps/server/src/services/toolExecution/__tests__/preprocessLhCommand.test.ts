import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  buildDeviceLhEnv,
  isDirectLhInvocation,
  isLhCommand,
  preprocessLhCommand,
  signDeviceRunToken,
} from '../preprocessLhCommand';

const mockSignUserJWT = vi.hoisted(() => vi.fn().mockResolvedValue('mock-jwt-token'));
const mockSignHeteroOperationJWT = vi.hoisted(() => vi.fn().mockResolvedValue('run-token'));

vi.mock('@/libs/trpc/utils/internalJwt', () => ({
  signHeteroOperationJWT: mockSignHeteroOperationJWT,
  signUserJWT: mockSignUserJWT,
}));

vi.mock('@/envs/app', () => ({
  appEnv: { APP_URL: 'https://app.lobehub.com' },
}));

vi.mock('@/utils/env', () => ({
  isDev: false,
}));

const CREDS = "LOBEHUB_JWT='mock-jwt-token' LOBEHUB_SERVER='https://app.lobehub.com'";
/**
 * Resolves an installable `@lobehub/cli` without running it, falling back to
 * the release below `latest` while npm cannot serve the newest one yet.
 */
const RESOLVE_CLI = [
  'lh_log=$(mktemp) || exit 1',
  'lh_resolve() {',
  '  lh_spec=$1; shift',
  `  lh_bin=$(npx --yes --package="$lh_spec" "$@" --call 'command -v lh' 2>>"$lh_log" </dev/null) &&`,
  '    case $lh_bin in /*/node_modules/.bin/lh) [ -x "$lh_bin" ] ;; *) false ;; esac',
  '}',
  'if ! lh_resolve @lobehub/cli; then',
  '  if lh_latest=$(npm view @lobehub/cli version --fetch-retries=0 --fetch-timeout=10000 2>>"$lh_log" </dev/null) &&',
  '    lh_resolve "@lobehub/cli@<$lh_latest" --fetch-retries=0 --fetch-timeout=20000; then',
  '    echo "lh: @lobehub/cli@$lh_latest cannot be downloaded from npm yet; using the release before it" >&2',
  '  else',
  '    cat "$lh_log" >&2; rm -f "$lh_log"; exit 1',
  '  fi',
  'fi',
  'rm -f "$lh_log"',
];
/**
 * The shim: an `lh` executable written to a fresh `PATH` directory, with
 * credentials scoped to the CLI process it execs rather than exported.
 */
const wrap = (command: string, extraEnv = '') =>
  [
    `__lobehub_lh_bin=$(mktemp -d) && trap '[ -s "$__lobehub_lh_bin"/.jobs ] || rm -rf "$__lobehub_lh_bin"' EXIT && trap 'exit 129' HUP && trap 'exit 130' INT && trap 'exit 143' TERM && cat > "$__lobehub_lh_bin"/lh <<'__LOBEHUB_LH_SHIM__' && chmod 700 "$__lobehub_lh_bin"/lh && export PATH="$__lobehub_lh_bin":"$PATH" || { echo 'lh: could not set up LobeHub CLI credentials' >&2; exit 1; }`,
    '#!/bin/sh',
    ...RESOLVE_CLI,
    `${CREDS}${extraEnv} exec "$lh_bin" "$@"`,
    '__LOBEHUB_LH_SHIM__',
    '(',
    `trap 'jobs -l > "$__lobehub_lh_bin"/.jobs; sed -n "s/^[[][0-9]*[]][ +-]*//; s/^ *\\([0-9][0-9]*\\).*/\\1/p" "$__lobehub_lh_bin"/.jobs > "$__lobehub_lh_bin"/.pids; mv "$__lobehub_lh_bin"/.pids "$__lobehub_lh_bin"/.jobs; if [ -s "$__lobehub_lh_bin"/.jobs ]; then (n=0; while read -r p; do while [ "$n" -lt 300 ] && kill -0 "$p" 2>/dev/null; do case "$(cat /proc/"$p"/stat 2>/dev/null)" in *") Z "*) break ;; esac; sleep 1; n=$((n + 1)); done; done < "$__lobehub_lh_bin"/.jobs; rm -rf "$__lobehub_lh_bin") >/dev/null 2>&1 </dev/null & fi' EXIT`,
    'lh() { "$__lobehub_lh_bin"/lh "$@"; }',
    command,
    ')',
  ].join('\n');

describe('preprocessLhCommand', () => {
  it.each(['echo hello', 'npm test', 'bash /tmp/run.sh', '   '])(
    'should return unchanged command without signing for non-lh command (%s)',
    async (command) => {
      mockSignUserJWT.mockClear();

      const result = await preprocessLhCommand(command, 'user-1');

      expect(result.isLhCommand).toBe(false);
      expect(result.skipSkillLookup).toBe(false);
      expect(result.command).toBe(command);
      expect(mockSignUserJWT).not.toHaveBeenCalled();
    },
  );

  it('should prepend the auth shim and keep the command verbatim', async () => {
    const result = await preprocessLhCommand('lh topic list --json', 'user-1');

    expect(result.isLhCommand).toBe(true);
    expect(result.skipSkillLookup).toBe(true);
    expect(result.command).toBe(wrap('lh topic list --json'));
  });

  it('should inject workspace scope for lh commands from workspace runs', async () => {
    const result = await preprocessLhCommand('lh agent view agt_123', 'user-1', {
      workspaceId: 'workspace-1',
    });

    expect(result.command).toBe(
      wrap('lh agent view agt_123', " LOBEHUB_WORKSPACE_ID='workspace-1'"),
    );
  });

  it('should hand the run its operation, agent, and topic ids for CLI attribution', async () => {
    const result = await preprocessLhCommand('lh task comment T-1 -m "done"', 'user-1', {
      agentId: 'agt_123',
      operationId: 'op-1',
      topicId: 'tpc_456',
      workspaceId: 'workspace-1',
    });

    expect(result.command).toBe(
      wrap(
        'lh task comment T-1 -m "done"',
        " LOBEHUB_WORKSPACE_ID='workspace-1' LOBEHUB_OPERATION_ID='op-1' LOBEHUB_AGENT_ID='agt_123' LOBEHUB_TOPIC_ID='tpc_456'",
      ),
    );
  });

  it('should shell-escape agentId and topicId containing quotes', async () => {
    const result = await preprocessLhCommand('lh task comment T-1 -m hi', 'user-1', {
      agentId: "agt-'1",
      topicId: "tpc-'2",
    });

    expect(result.command).toContain(String.raw`LOBEHUB_AGENT_ID='agt-'\''1'`);
    expect(result.command).toContain(String.raw`LOBEHUB_TOPIC_ID='tpc-'\''2'`);
  });

  it('should omit the run identity vars when the caller has no run context', async () => {
    const result = await preprocessLhCommand('lh topic list', 'user-1');

    expect(result.command).not.toContain('LOBEHUB_OPERATION_ID');
    expect(result.command).not.toContain('LOBEHUB_AGENT_ID');
    expect(result.command).not.toContain('LOBEHUB_TOPIC_ID');
  });

  it('should emit the JWT once regardless of how many lh calls the script makes', async () => {
    const cmd = 'lh topic list --page 1 && lh topic list --page 2 && echo "done"';
    const result = await preprocessLhCommand(cmd, 'user-1');

    expect(result.command).toBe(wrap(cmd));
    expect(result.command.match(/mock-jwt-token/g)).toHaveLength(1);
  });

  // Regression: the shim briefly used `export`, which put a full user auth
  // token in the environment of every command the model wrote — one
  // `echo $LOBEHUB_JWT` or `curl` away from exfiltration, and handed out even
  // to a script that merely mentions `lh` in quoted text, since detection is
  // deliberately permissive. Credentials must stay assignment-prefixed to the
  // `npx` process inside the `lh` wrapper.
  it('should keep credentials out of the parent shell environment', async () => {
    const result = await preprocessLhCommand('lh topic list && echo "$LOBEHUB_JWT"', 'user-1');

    // Only `PATH` is exported, never a credential.
    expect(result.command.match(/export /g)).toHaveLength(1);
    expect(result.command).toContain('export PATH=');

    const lines = result.command.split('\n');
    // The only occurrence of the token is inside the wrapper body, prefixed to
    // the CLI — so it scopes to that one process and nothing else inherits it.
    const tokenLines = lines.filter((line) => line.includes('mock-jwt-token'));
    expect(tokenLines).toHaveLength(1);
    expect(tokenLines[0]).toMatch(/^LOBEHUB_JWT='mock-jwt-token'.* exec "\$lh_bin" "\$@"$/);
  });

  it('should shell-escape values containing quotes', async () => {
    mockSignUserJWT.mockResolvedValueOnce("jwt-with-'quote");

    const result = await preprocessLhCommand('lh topic list', 'user-1');

    expect(result.command).toContain(String.raw`LOBEHUB_JWT='jwt-with-'\''quote'`);
  });

  it('should return error when JWT signing fails', async () => {
    mockSignUserJWT.mockRejectedValueOnce(new Error('sign failed'));

    const result = await preprocessLhCommand('lh topic list', 'user-1');

    expect(result.isLhCommand).toBe(true);
    expect(result.error).toBe('Failed to authenticate for CLI execution');
    expect(result.command).toBe('lh topic list');
  });

  // Belt-and-braces guard: `serverRuntimes/cloudSandbox.ts` already
  // short-circuits before ever calling this function for a share-visitor `lh`
  // command, but this function must independently refuse too — the caller
  // remembering to keep re-checking it must not be the only thing standing
  // between a share visitor and the creator's own JWT.
  it('should refuse and never sign a JWT when shareVisitorBlocked is set', async () => {
    mockSignUserJWT.mockClear();

    const result = await preprocessLhCommand('lh topic list', 'user-1', {
      shareVisitorBlocked: true,
    });

    expect(result.isLhCommand).toBe(true);
    expect(result.error).toBe('The LobeHub CLI is unavailable in shared conversations.');
    expect(result.command).toBe('lh topic list');
    expect(mockSignUserJWT).not.toHaveBeenCalled();
  });

  // Regression: the permissive shim detector also drove the visitor refusal,
  // so a harmless command that merely mentions `lh` was rejected outright.
  it('should run a visitor command that only mentions lh unchanged, without signing', async () => {
    mockSignUserJWT.mockClear();

    const command = "echo 'the lh CLI is unavailable here'";
    const result = await preprocessLhCommand(command, 'user-1', {
      shareVisitorBlocked: true,
    });

    expect(result.error).toBeUndefined();
    expect(result.command).toBe(command);
    expect(mockSignUserJWT).not.toHaveBeenCalled();
  });

  it('should leave a non-lh command untouched and never sign when shareVisitorBlocked is set', async () => {
    mockSignUserJWT.mockClear();

    const result = await preprocessLhCommand('bash /tmp/run.sh', 'user-1', {
      shareVisitorBlocked: true,
    });

    expect(result.isLhCommand).toBe(false);
    expect(result.error).toBeUndefined();
    expect(result.command).toBe('bash /tmp/run.sh');
    expect(mockSignUserJWT).not.toHaveBeenCalled();
  });
});

/**
 * Runs the prepared command in a real POSIX shell, the way the sandbox does.
 * The fake bin dir mirrors the sandbox: a global `lh` with no credentials
 * (what the model hit before), and an `npx` / `npm` pair standing in for the
 * registry, with the CLI releases `npx` would have installed. The CLI reports
 * the credentials its process actually received.
 *
 * `LH_TEST_UNPUBLISHED=<version>` models the minutes after a CLI publish, when
 * npm lists `<version>` as `latest` but its tarball still answers 404.
 */
describe('preprocessLhCommand in a real shell', () => {
  let fakeBin: string;

  beforeAll(() => {
    fakeBin = mkdtempSync(path.join(tmpdir(), 'lh-shim-test-'));
    const writeBin = (file: string, body: string) => {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `#!/bin/sh\n${body}\n`);
      chmodSync(file, 0o755);
    };
    const cli = (release: string) => path.join(fakeBin, release, 'node_modules/.bin/lh');
    writeBin(path.join(fakeBin, 'lh'), `echo "No authentication found. Run 'lh login' first."`);
    writeBin(
      cli('latest'),
      [
        'case $1 in',
        `  fail) echo ran >> '${fakeBin}/runs'; exit 3 ;;`,
        '  cat) cat ;;',
        '  id) echo "agent=${LOBEHUB_AGENT_ID:-none} topic=${LOBEHUB_TOPIC_ID:-none} op=${LOBEHUB_OPERATION_ID:-none}" ;;',
        '  *) echo "cli jwt=${LOBEHUB_JWT:-none}" ;;',
        'esac',
      ].join('\n'),
    );
    writeBin(cli('previous'), 'echo "previous cli jwt=${LOBEHUB_JWT:-none}"');
    // `npx -y <spec> <args>` runs the CLI (the old wrapper);
    // `npx --yes --package=<spec> --call 'command -v lh'` prints its path.
    writeBin(
      path.join(fakeBin, 'npx'),
      [
        `echo "\${LOBEHUB_JWT:-no token}" >> '${fakeBin}/npx.log'`,
        `echo "$*" >> '${fakeBin}/npx-args.log'`,
        'if [ "$1" = -y ]; then spec=$2; shift 2; else spec=${2#--package=}; fi',
        'case $spec in',
        '  @lobehub/cli)',
        '    if [ -n "$LH_TEST_UNPUBLISHED" ]; then',
        '      echo "npm error 404 Not Found - GET https://registry.npmjs.org/@lobehub/cli/-/cli-$LH_TEST_UNPUBLISHED.tgz - Not found" >&2',
        '      exit 1',
        '    fi',
        `    bin='${cli('latest')}' ;;`,
        `  "@lobehub/cli@<$LH_TEST_UNPUBLISHED") bin='${cli('previous')}' ;;`,
        '  *) echo "npm error notarget No matching version found for $spec" >&2; exit 1 ;;',
        'esac',
        // Any input npm read here would be lost to the CLI.
        'if [ "$1" = --yes ]; then cat >/dev/null; echo "$bin"; else exec "$bin" "$@"; fi',
      ].join('\n'),
    );
    writeBin(
      path.join(fakeBin, 'npm'),
      [
        'if [ "$*" = "view @lobehub/cli version --fetch-retries=0 --fetch-timeout=10000" ] &&',
        '  [ -z "$LH_TEST_REGISTRY_DOWN" ]; then',
        '  echo "$LH_TEST_UNPUBLISHED"',
        'else',
        '  echo "npm error code ECONNRESET" >&2; exit 1',
        'fi',
      ].join('\n'),
    );
  });

  afterAll(() => {
    rmSync(fakeBin, { force: true, recursive: true });
  });

  const shellEnv = (env: Record<string, string> = {}) => ({
    ...process.env,
    // An inherited token would mask a shim that failed to reach the CLI.
    LOBEHUB_JWT: undefined,
    PATH: `${fakeBin}:${process.env.PATH}`,
    ...env,
  });

  const run = async (command: string, shell = '/bin/sh') => {
    const { command: prepared } = await preprocessLhCommand(command, 'user-1');
    return execFileSync(shell, ['-c', prepared], { encoding: 'utf8', env: shellEnv() });
  };

  /** Like {@link run}, but keeps stderr and the exit status. */
  const runWith = async (command: string, env: Record<string, string> = {}, input?: string) => {
    const { command: prepared } = await preprocessLhCommand(command, 'user-1');
    const { status, stderr, stdout } = spawnSync('/bin/sh', ['-c', prepared], {
      encoding: 'utf8',
      env: shellEnv(env),
      input,
    });
    return { status, stderr, stdout };
  };

  // Regression: the wrapper ran a bare `npx -y @lobehub/cli`, which resolves
  // `latest` on every call. For minutes after each CLI release npm lists the
  // new version before it can serve its tarball, so every sandbox `lh` failed
  // with `npm error 404 … cli-0.0.98.tgz`, even with 0.0.97 already cached.
  it('runs the release before latest while npm cannot serve the newest one yet', async () => {
    const result = await runWith('lh whoami', { LH_TEST_UNPUBLISHED: '0.0.98' });

    expect(result.stdout).toBe('previous cli jwt=mock-jwt-token\n');
    expect(result.status).toBe(0);
    expect(result.stderr).toBe(
      'lh: @lobehub/cli@0.0.98 cannot be downloaded from npm yet; using the release before it\n',
    );
  });

  it("reports npm's own error when no release can be installed", async () => {
    const result = await runWith('lh whoami', {
      LH_TEST_REGISTRY_DOWN: '1',
      LH_TEST_UNPUBLISHED: '0.0.98',
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('npm error 404 Not Found - GET');
    expect(result.stderr).toContain('npm error code ECONNRESET');
  });

  // Resolving and running are separate steps so a failed install can retry;
  // a failure of the command itself must never run it a second time.
  it('runs a failing command once and keeps its exit status', async () => {
    rmSync(path.join(fakeBin, 'runs'), { force: true });

    const result = await runWith('lh fail');

    expect(result.status).toBe(3);
    expect(readFileSync(path.join(fakeBin, 'runs'), 'utf8')).toBe('ran\n');
    expect(result.stderr).toBe('');
  });

  // The first attempt fails at once with a 404 here, but the fallback's own download could still
  // stall for npm's five-minute default, past the sandbox's command timeout.
  it('bounds what the fallback install may wait for npm', async () => {
    rmSync(path.join(fakeBin, 'npx-args.log'), { force: true });

    await runWith('lh whoami', { LH_TEST_UNPUBLISHED: '0.0.98' });

    const [first, fallback] = readFileSync(path.join(fakeBin, 'npx-args.log'), 'utf8').split('\n');
    expect(first).not.toContain('--fetch-');
    expect(fallback).toContain('--fetch-retries=0 --fetch-timeout=20000');
  });

  it('passes piped input through to the CLI', async () => {
    expect((await runWith('lh cat', {}, 'doc body')).stdout).toBe('doc body');
  });

  it('keeps the token away from npm', async () => {
    rmSync(path.join(fakeBin, 'npx.log'), { force: true });

    await runWith('lh whoami', { LH_TEST_UNPUBLISHED: '0.0.98' });

    expect(readFileSync(path.join(fakeBin, 'npx.log'), 'utf8')).toBe('no token\nno token\n');
  });

  it('passes LOBEHUB_AGENT_ID and LOBEHUB_TOPIC_ID into the CLI process', async () => {
    const { command: prepared } = await preprocessLhCommand('lh id', 'user-1', {
      agentId: 'agt_1',
      operationId: 'op_1',
      topicId: 'tpc_1',
    });

    const stdout = execFileSync('/bin/sh', ['-c', prepared], { encoding: 'utf8', env: shellEnv() });
    expect(stdout).toBe('agent=agt_1 topic=tpc_1 op=op_1\n');
  });

  it('authenticates an lh the shell resolves itself', async () => {
    expect(await run('lh whoami')).toBe('cli jwt=mock-jwt-token\n');
  });

  // Regression: the shim was a shell function, which only exists inside the
  // shell that defined it. Any `lh` executed as a program — a child shell, an
  // `env` / `timeout` / `xargs` prefix, a script's subprocess — skipped it and
  // ran the unauthenticated global `lh` instead.
  it.each([
    ['a child shell', "sh -c 'lh whoami'"],
    ['an env prefix', 'env FOO=1 lh whoami'],
    ['xargs', 'echo whoami | xargs lh'],
    [
      'a node subprocess',
      `node -e "process.stdout.write(require('child_process').execFileSync('lh', ['whoami']))"`,
    ],
  ])('authenticates an lh reached through %s', async (_label, command) => {
    expect(await run(command)).toBe('cli jwt=mock-jwt-token\n');
  });

  // Regression: an inline `PATH=` assignment replaces the lookup path for that
  // one `lh`, skipping the exported wrapper directory.
  it('authenticates an lh whose inline PATH assignment puts another lh first', async () => {
    expect(await run(`PATH=${fakeBin}:"$PATH" lh whoami`)).toBe('cli jwt=mock-jwt-token\n');
  });

  // Regression: the sandbox session outlives the command, so a wrapper left on
  // disk kept a live user token readable by every later command in the topic.
  it('removes the credentialed wrapper once the command ends', async () => {
    const dir = await run('lh whoami >/dev/null; printf %s "$__lobehub_lh_bin"');

    expect(dir).not.toBe('');
    expect(existsSync(dir)).toBe(false);
  });

  it('removes it even when the command traps EXIT itself and exits non-zero', async () => {
    const error = await run(
      `lh whoami >/dev/null; trap 'echo bye' EXIT; printf '%s\\n' "$__lobehub_lh_bin"; exit 3`,
    ).catch((error_: { status: number; stdout: string }) => error_);

    expect(error).toMatchObject({ status: 3 });
    const [dir] = (error as { stdout: string }).stdout.split('\n');
    expect(dir).not.toBe('');
    expect(existsSync(dir)).toBe(false);
  });

  // Regression: removing the wrapper on exit raced a backgrounded `lh`, which
  // then ran the unauthenticated global `lh` (or failed to open the wrapper).
  it('keeps the wrapper for an lh started in the background after the script ends', async () => {
    const out = path.join(fakeBin, 'background.out');
    await run(`(sleep 1; lh whoami > '${out}') &`);

    expect(readFileSync(out, 'utf8')).toBe('cli jwt=mock-jwt-token\n');
  });

  // Regression: `jobs -p` lists one pid per job, so a background pipeline whose
  // first member exits early lost the wrapper under a later member's `lh`.
  // bash and dash format `jobs -l` differently; cover whichever are installed.
  it.each(['/bin/sh', '/bin/bash', '/bin/dash'].filter((shell) => existsSync(shell)))(
    'keeps the wrapper for every member of a background pipeline in %s',
    async (shell) => {
      const out = path.join(fakeBin, `pipeline-${path.basename(shell)}.out`);
      await run(`printf x | { sleep 1; lh whoami > '${out}'; } &`, shell);

      expect(readFileSync(out, 'utf8')).toBe('cli jwt=mock-jwt-token\n');
    },
  );

  // Regression: the job hand-off ran after the command, so an `exit` or a
  // `set -e` failure skipped it and the wrapper was removed under the job.
  it.each([
    ['an explicit exit', 'exit 0'],
    ['a set -e failure', 'set -e; false'],
  ])('keeps the wrapper for a background lh after %s', async (_label, ending) => {
    const out = path.join(fakeBin, `after-exit-${ending.length}.out`);
    await run(`(sleep 1; lh whoami > '${out}') & ${ending}`).catch(() => undefined);

    expect(readFileSync(out, 'utf8')).toBe('cli jwt=mock-jwt-token\n');
  });

  // Regression: joining every background job blocked the command on an
  // unrelated long-lived process such as a dev server.
  it('returns without waiting for a long-running background job, then removes the wrapper', async () => {
    const startedAt = Date.now();
    const dir = await run(
      `lh whoami >/dev/null; sleep 3 >/dev/null 2>&1 & printf %s "$__lobehub_lh_bin"`,
    );

    expect(Date.now() - startedAt).toBeLessThan(2000);
    expect(existsSync(`${dir}/lh`)).toBe(true);

    await vi.waitFor(() => expect(existsSync(dir)).toBe(false), { interval: 200, timeout: 6000 });
  });

  // Regression: a failed setup fell through to the command, whose `lh` then ran
  // the unauthenticated global binary.
  it('stops before the command when the wrapper cannot be written', async () => {
    const failBin = mkdtempSync(path.join(tmpdir(), 'lh-shim-fail-'));
    writeFileSync(path.join(failBin, 'mktemp'), '#!/bin/sh\nexit 1\n');
    chmodSync(path.join(failBin, 'mktemp'), 0o755);
    const { command: prepared } = await preprocessLhCommand('echo ran; lh whoami', 'user-1');

    let error: { status: number; stderr: string; stdout: string } | undefined;
    try {
      execFileSync('/bin/sh', ['-c', prepared], {
        encoding: 'utf8',
        env: {
          ...process.env,
          LOBEHUB_JWT: undefined,
          PATH: `${failBin}:${fakeBin}:${process.env.PATH}`,
        },
        stdio: 'pipe',
      });
    } catch (error_) {
      error = error_ as typeof error;
    } finally {
      rmSync(failBin, { force: true, recursive: true });
    }

    expect(error).toMatchObject({ status: 1 });
    expect(error!.stderr).toContain('could not set up LobeHub CLI credentials');
    expect(error!.stdout).not.toContain('ran');
  });

  it('keeps the token out of the script environment', async () => {
    expect(
      await run(
        'lh whoami >/dev/null; echo "shell jwt=${LOBEHUB_JWT:-none}"; env | grep -c LOBEHUB_JWT || true',
      ),
    ).toBe('shell jwt=none\n0\n');
  });
});

describe('isLhCommand', () => {
  // Every form below used to fall through the old
  // `/(?:^|&&|\|\||;)\s*lh(?:\s|$)/` pattern, leaving `lh` unresolved in the
  // sandbox. The multi-line one is the regression that broke self-editing:
  // "view yourself, then edit yourself" is naturally written as two lines.
  it.each([
    ['bare', 'lh'],
    ['leading whitespace', '  lh agent list'],
    ['after &&', 'cd /tmp && lh agent view agt_1'],
    ['after ||', 'lh agent view agt_1 || lh agent list'],
    ['after ;', 'lh a; lh b'],
    ['second line of a script', 'lh agent view agt_1 --json\nlh agent edit agt_1 -t x'],
    ['piped', 'lh agent view agt_1 --json | jq .title'],
    ['command substitution', 'echo $(lh agent view agt_1 --json)'],
    ['backticks', 'echo `lh agent list`'],
    ['subshell', '(lh agent view agt_1)'],
    ['brace group', '{ lh agent list; }'],
    ['loop body', 'for i in 1 2; do lh agent list; done'],
    ['if condition', 'if lh agent view agt_1; then echo ok; fi'],
    ['same-line case arm', 'case "$scope" in workspace) lh whoami ;; esac'],
    ['multiple case arms', 'case $x in a) lh agent list ;; b) lh topic list ;; esac'],
    ['inline env assignment', 'LOBEHUB_WORKSPACE_ID=ws lh agent list'],
    ['quoted inline assignment', 'FOO="a b" lh agent list'],
    // `!` and `time` are reserved words, so the shell still resolves `lh`
    // through the injected function — missing them left the command running as
    // a bare `lh` (not found in the sandbox, unscoped on a device).
    ['negated', '! lh whoami'],
    ['negated if condition', 'if ! lh whoami; then echo no; fi'],
    ['negated while condition', 'while ! lh agent list; do sleep 1; done'],
    ['negated after &&', 'cd /tmp && ! lh agent view agt_1'],
    ['timed', 'time lh agent list'],
    ['negated and timed', '! time lh agent list'],
    ['negated with inline assignment', '! FOO=1 lh agent list'],
    // Regression: `lh` reached through another program used to go undetected
    // (or get a shell-function shim the child process could not see), so it
    // ran the sandbox's own unauthenticated `lh` — "No authentication found"
    // mid-session, which agents reported as the injected JWT vanishing.
    ['timeout wrapper', 'echo start; timeout 120 lh doctor --json'],
    ['loop body behind timeout', 'for i in 1 2 3; do timeout 30 lh doctor --json; done'],
    ['child shell', "bash -c 'set -e; lh skill view skl_1 --json | jq -r .content'"],
    ['env prefix', 'env FOO=1 lh agent list'],
    ['nohup', 'nohup lh agent list &'],
    ['xargs', 'echo agt_1 | xargs lh agent view'],
    ['python subprocess', `python3 -c "import subprocess; subprocess.run(['lh', 'whoami'])"`],
    ['node child process', "node -e \"require('child_process').execFileSync('lh', ['whoami'])\""],
  ])('detects %s', (_label, command) => {
    expect(isLhCommand(command)).toBe(true);
  });

  it.each([
    ['plain command', 'echo hello'],
    ['substring of a word', 'echoalhough'],
    ['npm script name', 'npm run lhtest'],
    ['a local script of the same name', './lh agent list'],
    ['a path segment', 'ls /opt/lh'],
    ['a filename', 'cat lh.js'],
    ['a hyphenated script name', 'npm run lh-sync'],
    ['a home-relative path', '~/lh whoami'],
  ])('does not detect %s', (_label, command) => {
    expect(isLhCommand(command)).toBe(false);
  });
});

describe('isDirectLhInvocation', () => {
  it.each([
    ['bare', 'lh agent list'],
    ['after &&', 'cd /tmp && lh agent view agt_1'],
    ['second line of a script', 'echo hi\nlh whoami'],
    ['negated if condition', 'if ! lh whoami; then echo no; fi'],
  ])('detects %s', (_label, command) => {
    expect(isDirectLhInvocation(command)).toBe(true);
  });

  // These only mention `lh` (or reach it through another program), so a
  // visitor refusal keyed on them would block harmless commands.
  it.each([
    ['quoted prose', "echo 'the lh CLI is unavailable here'"],
    ['a comment', '# lh is not available\nls'],
    ['a timeout wrapper', 'timeout 60 lh whoami'],
  ])('does not detect %s', (_label, command) => {
    expect(isLhCommand(command)).toBe(true);
    expect(isDirectLhInvocation(command)).toBe(false);
  });
});

describe('buildDeviceLhEnv', () => {
  it('scopes the run to its workspace', () => {
    expect(buildDeviceLhEnv({ workspaceId: 'ws-1' })).toEqual({ LOBEHUB_WORKSPACE_ID: 'ws-1' });
  });

  it('sends no sign-in unless the run has its own', () => {
    expect(buildDeviceLhEnv({ workspaceId: 'ws-1' })).not.toHaveProperty('LOBEHUB_JWT');
  });

  it("sends the run's own sign-in with the server that signed it", () => {
    expect(buildDeviceLhEnv({ operationId: 'op-1', runToken: 'run-token' })).toEqual({
      LOBEHUB_JWT: 'run-token',
      LOBEHUB_OPERATION_ID: 'op-1',
      LOBEHUB_SERVER: 'https://app.lobehub.com',
    });
  });
});

describe('signDeviceRunToken', () => {
  it('signs a caller token bound to the run, device and workspace', async () => {
    await expect(
      signDeviceRunToken({
        deviceId: 'device-1',
        operationId: 'op-1',
        userId: 'user-1',
        workspaceId: 'ws-1',
      }),
    ).resolves.toBe('run-token');
    expect(mockSignHeteroOperationJWT).toHaveBeenLastCalledWith({
      capabilities: ['caller:act', 'work:write'],
      deviceId: 'device-1',
      expiresIn: '1h',
      operationId: 'op-1',
      userId: 'user-1',
      workspaceId: 'ws-1',
    });
  });

  it('lets the run post to Channels when asked to', async () => {
    await signDeviceRunToken({ channelPost: true, operationId: 'op-1', userId: 'user-1' });
    expect(mockSignHeteroOperationJWT).toHaveBeenLastCalledWith(
      expect.objectContaining({ capabilities: ['caller:act', 'channel:post', 'work:write'] }),
    );
  });

  it('binds a sandbox command’s Channel grant to its run', async () => {
    await preprocessLhCommand('lh channel list', 'user-1', {
      channelPost: true,
      operationId: 'op-1',
    });
    expect(mockSignUserJWT).toHaveBeenLastCalledWith('user-1', undefined, {
      channelPostOperationId: 'op-1',
    });
    await preprocessLhCommand('lh channel list', 'user-1', { operationId: 'op-1' });
    expect(mockSignUserJWT).toHaveBeenLastCalledWith('user-1');
  });

  it.each([
    ['a share visitor run', { operationId: 'op-1', shareVisitor: true, userId: 'user-1' }],
    ['no operation', { userId: 'user-1' }],
    ['no user', { operationId: 'op-1' }],
  ])('signs nothing for %s', async (_label, params) => {
    mockSignHeteroOperationJWT.mockClear();
    await expect(signDeviceRunToken(params)).resolves.toBeUndefined();
    expect(mockSignHeteroOperationJWT).not.toHaveBeenCalled();
  });

  it('returns undefined instead of throwing when signing fails', async () => {
    mockSignHeteroOperationJWT.mockRejectedValueOnce(new Error('no signing key'));
    await expect(signDeviceRunToken({ operationId: 'op-1', userId: 'user-1' })).resolves.toBe(
      undefined,
    );
  });

  it('returns undefined when there is neither a workspace nor a run id', () => {
    expect(buildDeviceLhEnv({})).toBeUndefined();
  });

  // Regression: only the workspace scope travelled to the device, so `lh goal
  // plan` there failed with "Current manager operation ID required" and a goal
  // whose manager ran on a device never left planning.
  it('passes the run id, in personal runs too', () => {
    expect(buildDeviceLhEnv({ operationId: 'op-1' })).toEqual({ LOBEHUB_OPERATION_ID: 'op-1' });
    expect(buildDeviceLhEnv({ operationId: 'op-1', workspaceId: 'ws-1' })).toEqual({
      LOBEHUB_OPERATION_ID: 'op-1',
      LOBEHUB_WORKSPACE_ID: 'ws-1',
    });
  });

  it('names the conversation, agent, device and model the command runs for', () => {
    expect(
      buildDeviceLhEnv({
        agentId: 'agt-1',
        deviceId: 'dev-1',
        model: 'claude-sonnet-5-5',
        operationId: 'op-1',
        provider: 'anthropic',
        topicId: 'tpc-1',
        workspaceId: 'ws-1',
      }),
    ).toEqual({
      LOBEHUB_AGENT_ID: 'agt-1',
      LOBEHUB_DEVICE_ID: 'dev-1',
      LOBEHUB_MODEL: 'claude-sonnet-5-5',
      LOBEHUB_OPERATION_ID: 'op-1',
      LOBEHUB_PROVIDER: 'anthropic',
      LOBEHUB_TOPIC_ID: 'tpc-1',
      LOBEHUB_WORKSPACE_ID: 'ws-1',
    });
  });

  it('omits each run identity the run does not have', () => {
    expect(buildDeviceLhEnv({ deviceId: 'dev-1', topicId: 'tpc-1' })).toEqual({
      LOBEHUB_DEVICE_ID: 'dev-1',
      LOBEHUB_TOPIC_ID: 'tpc-1',
    });
  });

  // Regression: this used to be gated on `isLhCommand(command)`, so an `lh`
  // the command reached indirectly got no scope and silently fell back to the
  // device credentials' personal tenancy. The device merges env into the
  // spawned process, so setting it unconditionally is what covers these.
  it('scopes commands that reach lh indirectly, which no detector could match', () => {
    for (const command of ['make deploy', './sync.sh', 'npm run sync']) {
      expect(isLhCommand(command)).toBe(false);
      expect(buildDeviceLhEnv({ workspaceId: 'ws-1' })).toEqual({ LOBEHUB_WORKSPACE_ID: 'ws-1' });
    }
  });
});
