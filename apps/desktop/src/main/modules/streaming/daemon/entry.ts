// Entry of the stream host daemon: the app's binary run as Node (ELECTRON_RUN_AS_NODE), started
// detached by the app so it outlives an app restart. It publishes this Mac's screen over its own
// Device Gateway connection and forks one stream host per session. Built to
// dist/streamHost/streamDaemon.js, next to the stream host bundle it forks.
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

import { forkNodeStreamHost } from '../host/nodeHostProcess';
import { STREAM_DAEMON_USER_DATA_ENV, STREAM_DAEMON_VERSION_ENV } from './env';
import { daemonFiles, readOrCreateConnectionId, writeDaemonStatus } from './files';
import { createDaemonGateway } from './gatewayAdapter';
import { listenJson } from './jsonSocket';
import type { AppToDaemon, DaemonToApp } from './protocol';
import { StreamHostDaemon } from './streamHostDaemon';

/** The log starts over once it grows past this, at the next daemon start. */
const MAX_LOG_BYTES = 5 * 1024 * 1024;

const userDataDir = process.env[STREAM_DAEMON_USER_DATA_ENV];
const version = process.env[STREAM_DAEMON_VERSION_ENV] ?? '0.0.0';
if (!userDataDir) {
  console.error('[streamDaemon] started without a user data folder');
  process.exit(1);
}

const files = daemonFiles(userDataDir);
mkdirSync(files.dir, { recursive: true });
try {
  if (statSync(files.log).size > MAX_LOG_BYTES) rmSync(files.log);
} catch {
  // No log yet.
}

const log = (message: string) => {
  try {
    appendFileSync(files.log, `${new Date().toISOString()} [${process.pid}] ${message}\n`);
  } catch {
    // Nowhere left to write to.
  }
};
const logger = {
  debug: () => {},
  error: (...args: unknown[]) => log(`error ${args.map(String).join(' ')}`),
  info: (...args: unknown[]) => log(args.map(String).join(' ')),
  warn: (...args: unknown[]) => log(`warn ${args.map(String).join(' ')}`),
};

const hostScript = path.join(__dirname, 'streamHost.js');
const connectionId = readOrCreateConnectionId(files.connectionId);

let server: Awaited<ReturnType<typeof listenJson>> | undefined;

const exit = (code: number) => {
  server?.close();
  try {
    rmSync(files.status, { force: true });
  } catch {
    // Already gone.
  }
  log(`exiting with ${code}`);
  process.exit(code);
};

const daemon = new StreamHostDaemon({
  createGateway: (config) =>
    createDaemonGateway(config, {
      connectionId,
      logger,
      // Another daemon of this install took over its connection: that one serves the app now.
      onReplaced: () => exit(0),
      userAgent: `LobeHub Desktop/${version} (stream host)`,
    }),
  createHost: () =>
    forkNodeStreamHost(hostScript, (level, message) => log(`host ${level} ${message}`)),
  exit,
  log,
  power: {
    // The display must stay on to be captured; caffeinate ends with this process.
    start: () => {
      const child = spawn('/usr/bin/caffeinate', ['-d', '-i', '-w', String(process.pid)], {
        stdio: 'ignore',
      });
      child.on('error', (error) => log(`caffeinate failed: ${error.message}`));
      return () => child.kill();
    },
  },
  version,
});

process.on('SIGTERM', () => exit(0));
process.on('uncaughtException', (error) => {
  log(`uncaught ${error.stack ?? error.message}`);
  exit(1);
});

listenJson<AppToDaemon, DaemonToApp>(files.socket, (link) => daemon.attachApp(link)).then(
  (listening) => {
    server = listening;
    writeDaemonStatus(files.status, { pid: process.pid, script: __filename });
    log(`stream host daemon ${version} listening on ${files.socket}`);
  },
  (error: NodeJS.ErrnoException) => {
    // Another live daemon already serves this install.
    log(`not starting: ${error.code ?? error.message}`);
    process.exit(0);
  },
);
