import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { detectDshCommand } from '../adapters/deepseekHarness/session';
import {
  probeRemotePlatform,
  resolveExternalAgentCommand,
  resolveRemotePlatformRuntime,
} from '../scan/scanHost';
import { resolveCliSpawnPlan } from './cliSpawn';
import { detectHeterogeneousCliCommand, invalidateLoginShellPathCache } from './resolveCliCommand';
import { WSL_NOTIFY_COMMAND } from './wsl';

// The whole Windows → WSL chain, run for real on a POSIX host: detection asks a
// stand-in `wsl.exe` (which execs inside this machine instead of a distro), the
// probe script runs in a real login shell, validation and launch go through the
// real spawn plan. Only `platform()` is faked.
vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof os>('node:os');
  return { ...actual, platform: vi.fn(() => 'win32') };
});

const execFileAsync = promisify(execFile);
const isPosix = process.platform !== 'win32';

let root: string;
const wslExe = () => `${root}\\System32\\wsl.exe`;

const writeExecutable = async (file: string, source: string) => {
  await mkdir(path.posix.dirname(file), { recursive: true });
  await writeFile(file, source);
  await chmod(file, 0o755);
};

beforeAll(async () => {
  if (!isPosix) return;
  root = await mkdtemp(path.join(os.tmpdir(), 'lobehub-wsl-'));

  // `wsl.exe --list --quiet` and `wsl.exe --distribution <d> --exec <cmd> …`, at
  // `${SystemRoot}\\System32\\wsl.exe` — on this POSIX host, one file next to `root`.
  await writeExecutable(
    wslExe(),
    `#!/bin/sh
if [ "$1" = "--list" ]; then
  if [ "$2" = "--running" ]; then
    [ -n "$TEST_WSL_RUNNING" ] || exit 1
    printf '%s\\n' "$TEST_WSL_RUNNING"
    exit 0
  fi
  printf 'FakeLinux\\n'
  [ "$TEST_WSL_DISTROS" != FakeLinux ] && printf 'Alternate\\n'
  exit 0
fi
[ "$1" = "--distribution" ] || exit 2
[ -z "$TEST_WSL_TRACE" ] || printf '%s\\n' "$2" >> "$TEST_WSL_TRACE"
export HOME="$SystemRoot/$2's home"
export PATH="$SystemRoot/$2:$PATH"
shift 2
[ "$1" = "--exec" ] || exit 2
shift
exec "$@"
`,
  );
  await writeExecutable(
    path.join(root, 'linux-bin', 'agent'),
    `#!/bin/sh
case "$1" in
  --help) printf 'Usage: agent [options] [command] [prompt...]\\n\\nStart the Cursor Agent\\n' ;;
  --version) printf '2026.12.3\\n' ;;
  acp) if [ "$2" = '--help' ]; then printf 'Usage: agent acp [options]\\n'; else printf 'cursor-run:%s\\n' "$*"; fi ;;
  *) printf 'cursor-run:%s\\n' "$*" ;;
esac
`,
  );
  await writeExecutable(path.join(root, 'linux-bin', 'dsh'), "#!/bin/sh\nprintf '0.9.0\\n'\n");
  await writeExecutable(
    path.join(root, 'FakeLinux', 'hermes'),
    `#!/bin/sh
case "$1" in
  --version) printf 'Hermes Agent v0.20.5\\n' ;;
  --help) printf 'usage: hermes\\n' ;;
  chat) printf '%s\\n' "$3" ;;
esac
`,
  );
  const openClawScript = `#!/bin/sh
case "$1" in
  --version) printf 'OpenClaw 2026.1.29\\n' ;;
  --help) printf 'Usage: openclaw\\n' ;;
esac
`;
  await writeExecutable(path.join(root, 'FakeLinux', 'openclaw'), openClawScript);
  await writeExecutable(path.join(root, 'Alternate', 'openclaw'), openClawScript);
  await writeExecutable(
    path.join(root, 'FakeLinux', WSL_NOTIFY_COMMAND),
    "#!/bin/sh\nprintf 'Usage: unrelated-cli\\n'\n",
  );
  await writeExecutable(
    path.join(root, "Alternate's home", '.local', 'bin', WSL_NOTIFY_COMMAND),
    `#!/bin/sh
case "$1" in
  --help) printf 'Usage: ${WSL_NOTIFY_COMMAND} [options] [command]\\n' ;;
  notify) printf 'Usage: ${WSL_NOTIFY_COMMAND} notify [options]\\n  --topic --message-id --json\\n' ;;
esac
`,
  );
});

afterAll(async () => {
  if (!root) return;
  await rm(root, { force: true, recursive: true });
  await rm(wslExe(), { force: true });
});

beforeEach(() => {
  invalidateLoginShellPathCache();
  vi.stubEnv('SystemRoot', root);
  vi.stubEnv('LOCALAPPDATA', path.join(root, 'no-such-dir'));
  vi.stubEnv('APPDATA', path.join(root, 'no-such-dir'));
  // The fake distro's login shell inherits this PATH, as a real one has its own.
  vi.stubEnv('HOME', root);
  vi.stubEnv('PATH', `${path.join(root, 'linux-bin')}:/usr/bin:/bin`);
  vi.stubEnv('SHELL', '/bin/sh');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe.runIf(isPosix)('agents inside WSL, end to end', () => {
  it('finds Cursor in WSL when Windows has none, and launches it through wsl.exe', async () => {
    const status = await detectHeterogeneousCliCommand('cursor', 'agent');

    expect(status).toMatchObject({
      available: true,
      path: `wsl://FakeLinux${path.join(root, 'linux-bin', 'agent')}`,
    });

    const plan = await resolveCliSpawnPlan(status.path!, ['acp', '--trust'], process.env);
    expect(plan.command).toBe(wslExe());

    const { stdout } = await execFileAsync(plan.command, plan.args, { env: plan.env });
    expect(stdout.trim()).toBe('cursor-run:acp --trust');
  });

  it('finds the DeepSeek Harness CLI in WSL', async () => {
    const status = await detectDshCommand();

    expect(status).toMatchObject({
      available: true,
      path: `wsl://FakeLinux${path.join(root, 'linux-bin', 'dsh')}`,
      version: '0.9.0',
    });
  });

  it('reports a CLI missing from both sides as unavailable', async () => {
    const status = await detectHeterogeneousCliCommand('qoder', 'qodercli');

    expect(status.available).toBe(false);
  });

  it('launches Hermes in WSL with literal prompt arguments and forwards run identity', async () => {
    const prompt = String.raw`C:\work\notes.txt has context`;
    const runtime = await resolveRemotePlatformRuntime('hermes', {
      ...process.env,
      LOBEHUB_TOPIC_ID: 'wsl-topic',
      WSLENV: 'EXISTING/p',
    });

    expect(runtime).toMatchObject({ available: true, version: expect.stringContaining('0.20.5') });
    if (!runtime.available) throw new Error(runtime.error);
    const args = ['chat', '--query', prompt];
    const plan = await runtime.prepareSpawn(args);
    expect(plan.command).toBe(wslExe());
    expect(plan.args.slice(0, 4)).toEqual(['--distribution', 'FakeLinux', '--exec', 'env']);
    expect(plan.args[4]).toContain(path.join(root, 'FakeLinux'));
    expect(plan.args.slice(6)).toEqual(args);
    expect(plan.env.WSLENV?.split(':')).toEqual(
      expect.arrayContaining(['EXISTING/p', 'LOBEHUB_TOPIC_ID/u']),
    );
    expect(plan.args.join(' ')).not.toContain('wsl-topic');
    await expect(runtime.execute(args)).resolves.toMatchObject({ stdout: `${prompt}\n` });
  });

  it('skips an OpenClaw distro without the matching notify CLI', async () => {
    const runtime = await resolveRemotePlatformRuntime('openclaw');

    expect(runtime).toMatchObject({
      available: true,
      notifyCommand: `'${root}/Alternate'"'"'s home/.local/bin/${WSL_NOTIFY_COMMAND}'`,
    });
    if (!runtime.available) throw new Error(runtime.error);
    const plan = await runtime.prepareSpawn(['agent', '--local']);
    expect(plan.args[1]).toBe('Alternate');
    expect(plan.args[4]).toContain(path.join(root, "Alternate's home", '.local', 'bin'));
  });

  it('does not validate cached agents in stopped distros during a passive scan', async () => {
    const trace = path.join(root, 'wsl-trace');
    // Full detection can find both distros (including the matching notify CLI).
    expect((await resolveExternalAgentCommand('openclaw')).available).toBe(true);
    await writeFile(trace, '');
    vi.stubEnv('TEST_WSL_TRACE', trace);
    vi.stubEnv('TEST_WSL_RUNNING', '');
    invalidateLoginShellPathCache({ keepWslCache: true });

    const options = { wslScope: 'running' } as const;
    expect((await detectDshCommand(undefined, undefined, options)).available).toBe(false);
    expect((await resolveExternalAgentCommand('hermes', options)).available).toBe(false);
    expect((await resolveExternalAgentCommand('openclaw', options)).available).toBe(false);
    expect(await readFile(trace, 'utf8')).toBe('');

    // A user-initiated full scan/launch still finds the WSL-only agent.
    invalidateLoginShellPathCache();
    expect((await resolveExternalAgentCommand('openclaw')).available).toBe(true);
    expect(await readFile(trace, 'utf8')).toContain('Alternate');
  });

  it('reports an actionable reason when OpenClaw has no notify CLI in its distro', async () => {
    vi.stubEnv('TEST_WSL_DISTROS', 'FakeLinux');
    await expect(probeRemotePlatform('openclaw')).resolves.toEqual({
      available: false,
      reason: expect.stringContaining(`Install ${WSL_NOTIFY_COMMAND}`),
    });
  });
});
