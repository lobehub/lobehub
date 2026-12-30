import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { stripVTControlCharacters } from 'node:util';

const OUTPUT_TAIL_LENGTH = 2000;

/**
 * What an installer script may read from the host's environment. The host (`lh connect`, the
 * desktop app) can hold tokens and API keys, and a vendor's script needs none of them.
 *
 * `SUDO_*` stay: some installers refuse to run under sudo, and hiding it would defeat that check.
 */
const INSTALL_ENV_KEYS = new Set([
  'ALL_PROXY',
  'CURL_CA_BUNDLE',
  'HOME',
  'HTTPS_PROXY',
  'HTTP_PROXY',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'LOGNAME',
  'NO_PROXY',
  'PATH',
  'SHELL',
  'SSL_CERT_DIR',
  'SSL_CERT_FILE',
  'SUDO_GID',
  'SUDO_UID',
  'SUDO_USER',
  'TMPDIR',
  'USER',
  'XDG_CACHE_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
]);

export const buildInstallEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(
    // Proxy variables are read in lower case too (`https_proxy`).
    Object.entries(env).filter(([key]) => INSTALL_ENV_KEYS.has(key.toUpperCase())),
  ) as NodeJS.ProcessEnv;

/**
 * Run one install command (`curl … | bash`) to its end and return the last lines it printed.
 *
 * - `pipefail`: a download that fails would otherwise feed an empty script to `bash`, which
 *   succeeds without installing anything.
 * - Its own session, without a terminal: an installer cannot stop to ask a question on the terminal
 *   `lh connect` was started from, and a timeout ends everything it started.
 */
export const runInstallCommand = (
  command: string,
  { env, timeoutMs }: { env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<string> =>
  new Promise((resolve, reject) => {
    const child = spawn('bash', ['-o', 'pipefail', '-c', command], {
      cwd: homedir(),
      detached: true,
      env: { ...buildInstallEnv(env), TERM: 'dumb' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let output = '';
    const collect = (chunk: Buffer) => {
      // Trimmed as it grows: a progress bar can print far more than the lines that matter.
      output = (output + chunk.toString('utf8')).slice(-OUTPUT_TAIL_LENGTH * 4);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const tail = () => stripVTControlCharacters(output).trim().slice(-OUTPUT_TAIL_LENGTH);

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {
        // It ended in the meantime.
      }
      // A process that moved to a session of its own survives the kill and holds
      // the pipes open, and `close` waits for them.
      child.stdout.destroy();
      child.stderr.destroy();
    }, timeoutMs);

    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(tail());
        return;
      }
      const reason = timedOut
        ? `The installer did not finish within ${Math.round(timeoutMs / 60_000)} minutes`
        : `The installer exited with ${code === null ? `signal ${signal}` : `code ${code}`}`;
      reject(new Error([tail(), reason].filter(Boolean).join('\n')));
    });
  });
