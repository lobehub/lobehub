import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/**
 * A client for the `lh term` host on this machine, enough for a one-time secret to find a session
 * by name and type into it.
 *
 * Mirrors the wire protocol of `apps/cli/src/term/protocol.ts` in lobehub/lobehub: one JSON line
 * `{ token, version, op, ...args }` per connection, answered with one line
 * (`{ ok: true, result }` or `{ ok: false, code, error }`). Where the host listens and the token it
 * expects live in `term.json` in the CLI home.
 *
 * That file decides where a password is sent, so it is trusted only when it could not have been
 * planted: a regular file owned by this user with no group or other access, in a directory no one
 * else can write, pointing at a socket this user owns.
 */

/** `TERM_PROTOCOL_VERSION` of the CLI; bumped there only for a breaking change. */
export const LOCAL_TERM_PROTOCOL_VERSION = 1;

/** `SESSION_NAME_PATTERN` of the CLI: anything else cannot be a session name. */
const SESSION_NAME_PATTERN = /^\w[\w.-]{0,63}$/;

const REQUEST_TIMEOUT_MS = 5000;

/** The CLI home: `~/.lobehub`, or the directory `LOBEHUB_CLI_HOME` names under home. */
export const resolveLocalTermHome = (env: NodeJS.ProcessEnv = process.env) =>
  path.join(os.homedir(), env.LOBEHUB_CLI_HOME?.trim() || '.lobehub');

export type LocalTermErrorCode =
  'host_unavailable' | 'not_found' | 'not_running' | 'refused' | 'unsupported' | 'untrusted_state';

export class LocalTermError extends Error {
  constructor(
    readonly code: LocalTermErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'LocalTermError';
  }
}

export interface LocalTermSession {
  name: string;
  pid: number;
  status: 'exited' | 'running';
}

interface HostState {
  endpoint: string;
  token: string;
}

const NO_HOST = 'No `lh term` host is running on this machine.';

const isPrivateTo = (stat: fs.Stats, uid: number, writableBits: number) =>
  stat.uid === uid && (stat.mode & writableBits) === 0;

/** Read `term.json`, refusing one that another account could have written. */
export const readTrustedHostState = (
  home: string,
  uid: number | undefined = process.getuid?.(),
): HostState => {
  if (uid === undefined)
    throw new LocalTermError('unsupported', '`lh term` sessions are supported on macOS and Linux.');

  const file = path.join(home, 'term.json');
  let fileStat: fs.Stats;
  let homeStat: fs.Stats;
  try {
    homeStat = fs.statSync(home);
    fileStat = fs.lstatSync(file);
  } catch {
    throw new LocalTermError('host_unavailable', NO_HOST);
  }
  if (!homeStat.isDirectory() || !isPrivateTo(homeStat, uid, 0o022))
    throw new LocalTermError(
      'untrusted_state',
      `${home} is writable by other users, so its \`lh term\` host is not trusted.`,
    );
  if (!fileStat.isFile() || !isPrivateTo(fileStat, uid, 0o077))
    throw new LocalTermError(
      'untrusted_state',
      `${file} is not a private file of this user, so its \`lh term\` host is not trusted.`,
    );

  let state: Partial<HostState>;
  try {
    state = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    throw new LocalTermError('host_unavailable', NO_HOST);
  }
  if (typeof state?.endpoint !== 'string' || typeof state?.token !== 'string')
    throw new LocalTermError('host_unavailable', NO_HOST);

  let socketStat: fs.Stats;
  try {
    socketStat = fs.lstatSync(state.endpoint);
  } catch {
    throw new LocalTermError('host_unavailable', NO_HOST);
  }
  if (!socketStat.isSocket() || socketStat.uid !== uid)
    throw new LocalTermError(
      'untrusted_state',
      'The `lh term` host socket is not owned by this user, so it is not trusted.',
    );
  return { endpoint: state.endpoint, token: state.token };
};

type TermRequest = { enter?: boolean; name: string; op: 'send'; text?: string } | { op: 'list' };

/** One request on its own connection. The request line is never logged: it may carry a secret. */
const exchange = (state: HostState, request: TermRequest): Promise<unknown> =>
  new Promise((resolve, reject) => {
    const socket = net.connect(state.endpoint);
    socket.setEncoding('utf8');
    socket.setTimeout(REQUEST_TIMEOUT_MS);
    let buffer = '';
    let settled = false;
    const settle = (run: () => void) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      run();
    };

    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline === -1) return;
      settle(() => {
        let response: { code?: string; error?: string; ok?: boolean; result?: unknown };
        try {
          response = JSON.parse(buffer.slice(0, newline));
        } catch {
          return reject(
            new LocalTermError('host_unavailable', 'The `lh term` host sent a malformed answer.'),
          );
        }
        if (response.ok) return resolve(response.result);
        const code: LocalTermErrorCode =
          response.code === 'not_found'
            ? 'not_found'
            : response.code === 'not_running'
              ? 'not_running'
              : 'refused';
        reject(
          new LocalTermError(
            code,
            `The \`lh term\` host refused: ${response.error ?? response.code}`,
          ),
        );
      });
    });
    socket.once('connect', () => {
      socket.write(
        `${JSON.stringify({ ...request, token: state.token, version: LOCAL_TERM_PROTOCOL_VERSION })}\n`,
      );
    });
    socket.once('timeout', () =>
      settle(() =>
        reject(new LocalTermError('host_unavailable', 'The `lh term` host did not answer.')),
      ),
    );
    socket.once('error', () =>
      settle(() => reject(new LocalTermError('host_unavailable', NO_HOST))),
    );
    socket.once('close', () =>
      settle(() =>
        reject(new LocalTermError('host_unavailable', 'The `lh term` host closed the connection.')),
      ),
    );
  });

export interface LocalTermClient {
  /** The running session named `name`; throws a {@link LocalTermError} otherwise. */
  findSession: (name: string) => Promise<LocalTermSession>;
  /** Type `text` into the session, then Enter when asked. */
  send: (name: string, input: { enter?: boolean; text?: string }) => Promise<void>;
}

export const createLocalTermClient = (
  options: { home?: () => string; readState?: (home: string) => HostState } = {},
): LocalTermClient => {
  const state = () =>
    (options.readState ?? readTrustedHostState)((options.home ?? resolveLocalTermHome)());

  return {
    findSession: async (name) => {
      if (!SESSION_NAME_PATTERN.test(name))
        throw new LocalTermError('not_found', `No terminal session is named "${name}".`);
      const result = (await exchange(state(), { op: 'list' })) as {
        sessions?: Partial<LocalTermSession>[];
      };
      const session = result?.sessions?.find((s) => s?.name === name);
      if (!session || typeof session.pid !== 'number')
        throw new LocalTermError('not_found', `No terminal session is named "${name}".`);
      if (session.status !== 'running')
        throw new LocalTermError('not_running', 'That terminal session is not running.');
      return { name, pid: session.pid, status: 'running' };
    },
    send: async (name, input) => {
      await exchange(state(), { enter: input.enter, name, op: 'send', text: input.text });
    },
  };
};

let localTerms: LocalTermClient | undefined;

export const getLocalTerms = (): LocalTermClient => (localTerms ??= createLocalTermClient());
