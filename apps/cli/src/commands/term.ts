import path from 'node:path';

import type { Command } from 'commander';
import pc from 'picocolors';

import { cliVersion } from '../pkg';
import { attachSession } from '../term/attach';
import { buildSessionEnv, request, requestWithHost, TermClientError } from '../term/client';
import { TermHost } from '../term/host';
import type { TermReadResult, TermSessionInfo, TermWaitResult } from '../term/protocol';
import { getTermHomeDir } from '../term/protocol';
import { joinCommandLine } from '../term/text';
import { loadPty, setPtyModulePath } from '../utils/pty';

/** Exit status of `lh term wait` when it timed out, as `timeout(1)` uses. */
export const WAIT_TIMEOUT_EXIT_CODE = 124;

const DEFAULT_WAIT_TIMEOUT_MS = 30_000;

const fail = (error: unknown, json?: boolean): never => {
  const message = (error as Error).message ?? String(error);
  const code = error instanceof TermClientError ? error.code : undefined;
  if (json) console.log(JSON.stringify({ code, error: message }, null, 2));
  else console.error(`${pc.red('✗')} ${message}`);
  process.exit(1);
};

const printJson = (data: unknown) => console.log(JSON.stringify(data, null, 2));

const parseIntOption = (value: string) => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 0) throw new Error(`Expected a number, got "${value}".`);
  return parsed;
};

const collectKeys = (value: string, previous: string[] = []) => [
  ...previous,
  ...value
    .split(',')
    .map((key) => key.trim())
    .filter(Boolean),
];

/** Whether a read/list on a machine with no host should report "nothing" rather than fail. */
const isHostDown = (error: unknown) =>
  error instanceof TermClientError && error.code === 'host_unavailable';

const formatSession = (session: TermSessionInfo) => {
  const state =
    session.status === 'running'
      ? pc.green('running')
      : pc.dim(`exited${session.exitCode === undefined ? '' : ` (${session.exitCode})`}`);
  const attached = session.attached > 0 ? pc.cyan(` attached:${session.attached}`) : '';
  return `${pc.bold(session.name)}  ${state}${attached}  ${pc.dim(session.cwd)}\n    ${session.command}`;
};

export function registerTermCommand(program: Command) {
  const term = program
    .command('term')
    .description(
      'Persistent terminal sessions on this machine: start a program, type into it, read its screen, wait for output, and let a person attach to it',
    )
    .addHelpText(
      'after',
      `
Sessions live in a background term host, not in the shell that started them,
so they survive this command, the agent run and a restart of \`lh connect\`.
Use one for anything interactive (a password or login prompt, a REPL, a TUI)
or long-running that you need to come back to (a dev server, a watcher).

Examples:
  lh term new --name login -- gh auth login
  lh term read login                      # what the screen shows now
  lh term send login --keys Down --enter  # pick the next menu item
  lh term new --name dev -- npm run dev
  lh term wait dev --for "ready in" --timeout 120000
  lh term send dev "rs" --enter && lh term wait dev --idle 2000
  lh term attach login                    # a person takes over; Ctrl-] detaches
  lh term kill dev

From another machine, a person attaches with:
  lh device exec -t <deviceId> -- lh term attach <name>
`,
    );

  // ── new ───────────────────────────────────────────────
  term
    .command('new')
    .description('Start a session running a command, or an interactive shell when none is given')
    .argument(
      '[command...]',
      'Command to run (put it after --); one quoted argument is a full command line',
    )
    .option('-n, --name <name>', 'Session name (default: t1, t2, …)')
    .option('--cwd <dir>', 'Working directory (default: the current one)')
    .option('--cols <n>', 'Terminal width', parseIntOption)
    .option('--rows <n>', 'Terminal height', parseIntOption)
    .option('--json', 'Print structured JSON')
    .action(
      async (
        command: string[],
        options: { cols?: number; cwd?: string; json?: boolean; name?: string; rows?: number },
      ) => {
        try {
          const session = await requestWithHost<TermSessionInfo>({
            cols: options.cols,
            command: command.length > 0 ? joinCommandLine(command) : undefined,
            // The host runs elsewhere; a relative path must mean this caller's directory.
            cwd: path.resolve(options.cwd ?? process.cwd()),
            env: buildSessionEnv(process.env),
            name: options.name,
            op: 'new',
            rows: options.rows,
          });
          if (options.json) return printJson(session);
          console.log(
            `${pc.green('✓')} Started session ${pc.bold(session.name)} (pid ${session.pid})`,
          );
          console.log(pc.dim(`  Read it: lh term read ${session.name}`));
        } catch (error) {
          fail(error, options.json);
        }
      },
    );

  // ── send ──────────────────────────────────────────────
  term
    .command('send')
    .description('Type text and/or keys into a session')
    .argument('<name>', 'Session name')
    .argument('[text]', 'Text to type, sent as-is')
    .option(
      '-k, --keys <keys>',
      'Keys sent after the text, comma-separated or repeated: Enter, Tab, Esc, Space, Backspace, Up, Down, Left, Right, Home, End, PageUp, PageDown, F1-F12, C-c (Ctrl+C), M-x (Alt+X)',
      collectKeys,
    )
    .option('-e, --enter', 'Press Enter at the end')
    .option('--json', 'Print structured JSON')
    .action(
      async (
        name: string,
        text: string | undefined,
        options: { enter?: boolean; json?: boolean; keys?: string[] },
      ) => {
        try {
          const result = await request<{ cursor: number }>({
            enter: options.enter,
            keys: options.keys,
            name,
            op: 'send',
            text,
          });
          if (options.json) return printJson(result);
          console.log(`${pc.green('✓')} Sent to ${pc.bold(name)}`);
        } catch (error) {
          fail(error, options.json);
        }
      },
    );

  // ── read ──────────────────────────────────────────────
  term
    .command('read')
    .description(
      'Read a session: the current screen (default), the last lines, or the output since a cursor',
    )
    .argument('<name>', 'Session name')
    .option('--tail [lines]', 'The last N rendered lines, scrollback included (default 50)')
    .option(
      '--since <cursor>',
      'Plain-text output after a cursor from an earlier read/wait/send',
      parseIntOption,
    )
    .option('--raw', 'With --since: keep ANSI escape sequences')
    .option('--json', 'Print structured JSON (includes cursor and status)')
    .action(
      async (
        name: string,
        options: { json?: boolean; raw?: boolean; since?: number; tail?: boolean | string },
      ) => {
        try {
          const mode = options.since !== undefined ? 'since' : options.tail ? 'tail' : 'screen';
          const result = await request<TermReadResult>({
            cursor: options.since,
            lines: typeof options.tail === 'string' ? parseIntOption(options.tail) : undefined,
            mode,
            name,
            op: 'read',
            raw: options.raw,
          });
          if (options.json) return printJson(result);
          process.stdout.write(result.output.endsWith('\n') ? result.output : `${result.output}\n`);
          if (result.status === 'exited') {
            console.error(
              pc.dim(
                `[exited${result.exitCode === undefined ? '' : ` with code ${result.exitCode}`}]`,
              ),
            );
          }
        } catch (error) {
          fail(error, options.json);
        }
      },
    );

  // ── wait ──────────────────────────────────────────────
  term
    .command('wait')
    .description(
      'Wait until output matches a regex, the program exits, or output goes quiet; searches output since the last send unless --since is given',
    )
    .argument('<name>', 'Session name')
    .option('-f, --for <regex>', 'Regex to wait for in the plain-text output')
    .option('--exit', 'Wait for the program to exit')
    .option('--idle <ms>', 'Wait until no output arrives for this long', parseIntOption)
    .option('--since <cursor>', 'Search output after this cursor instead', parseIntOption)
    .option(
      '-t, --timeout <ms>',
      `Give up after this long (default ${DEFAULT_WAIT_TIMEOUT_MS}, max 600000); exits ${WAIT_TIMEOUT_EXIT_CODE} on timeout`,
      parseIntOption,
    )
    .option('--json', 'Print structured JSON')
    .action(
      async (
        name: string,
        options: {
          exit?: boolean;
          for?: string;
          idle?: number;
          json?: boolean;
          since?: number;
          timeout?: number;
        },
      ) => {
        try {
          const result = await request<TermWaitResult>({
            exit: options.exit,
            idleMs: options.idle,
            name,
            op: 'wait',
            pattern: options.for,
            since: options.since,
            timeoutMs: options.timeout ?? DEFAULT_WAIT_TIMEOUT_MS,
          });
          if (options.json) printJson(result);
          else {
            if (result.output)
              process.stdout.write(
                result.output.endsWith('\n') ? result.output : `${result.output}\n`,
              );
            const detail =
              result.reason === 'exit'
                ? `exited${result.exitCode === undefined ? '' : ` with code ${result.exitCode}`}`
                : result.reason;
            console.error(pc.dim(`[${detail}]`));
          }
          if (result.reason === 'timeout') process.exit(WAIT_TIMEOUT_EXIT_CODE);
        } catch (error) {
          fail(error, options.json);
        }
      },
    );

  // ── attach ────────────────────────────────────────────
  term
    .command('attach')
    .description(
      'Take over a session interactively in this terminal; Ctrl-] detaches and leaves it running',
    )
    .argument('<name>', 'Session name')
    .action(async (name: string) => {
      try {
        process.exitCode = await attachSession(name);
      } catch (error) {
        fail(error);
      }
    });

  // ── list ──────────────────────────────────────────────
  term
    .command('list')
    .alias('ls')
    .description('List sessions')
    .option('--json', 'Print structured JSON')
    .action(async (options: { json?: boolean }) => {
      try {
        let sessions: TermSessionInfo[] = [];
        try {
          sessions = (await request<{ sessions: TermSessionInfo[] }>({ op: 'list' })).sessions;
        } catch (error) {
          if (!isHostDown(error)) throw error;
        }
        if (options.json) return printJson(sessions);
        if (sessions.length === 0) return console.log('No terminal sessions.');
        for (const session of sessions) console.log(formatSession(session));
      } catch (error) {
        fail(error, options.json);
      }
    });

  // ── kill ──────────────────────────────────────────────
  term
    .command('kill')
    .description('End a session and its program')
    .argument('[name]', 'Session name')
    .option('--all', 'End every session')
    .option('--json', 'Print structured JSON')
    .action(async (name: string | undefined, options: { all?: boolean; json?: boolean }) => {
      try {
        if (!name && !options.all) throw new Error('Name a session, or pass --all.');
        let killed: string[] = [];
        try {
          killed = (await request<{ killed: string[] }>({ all: options.all, name, op: 'kill' }))
            .killed;
        } catch (error) {
          if (!(options.all && isHostDown(error))) throw error;
        }
        if (options.json) return printJson({ killed });
        console.log(
          killed.length > 0
            ? `${pc.green('✓')} Ended ${killed.join(', ')}`
            : 'No terminal sessions.',
        );
      } catch (error) {
        fail(error, options.json);
      }
    });

  // ── host (internal) ───────────────────────────────────
  term
    .command('host', { hidden: true })
    .description('Internal: run the term host in the foreground')
    .action(async () => {
      const ptyPath = process.env.LOBEHUB_NODE_PTY_PATH;
      if (ptyPath) setPtyModulePath(ptyPath);
      let pty: Awaited<ReturnType<typeof loadPty>>;
      try {
        pty = await loadPty();
      } catch (error) {
        console.error(
          `lh term needs @lydell/node-pty, which this lh build cannot load: ${(error as Error).message}`,
        );
        process.exit(1);
      }

      const host = new TermHost({
        home: getTermHomeDir(),
        onIdle: () => void host.stop().then(() => process.exit(0)),
        spawnPty: (file, args, options) => pty.spawn(file, args, options),
        version: cliVersion,
      });

      if (!(await host.start())) {
        console.log(`[${new Date().toISOString()}] another term host is already running`);
        process.exit(0);
      }
      console.log(
        `[${new Date().toISOString()}] term host ${cliVersion} listening (pid ${process.pid})`,
      );

      const shutdown = () => void host.stop().then(() => process.exit(0));
      process.on('SIGTERM', shutdown);
      process.on('SIGINT', shutdown);
      // Detached from the terminal that started it; a closing terminal must not end it.
      process.on('SIGHUP', () => {});
    });
}
