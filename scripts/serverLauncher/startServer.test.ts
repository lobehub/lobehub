import { EventEmitter } from 'node:events';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';

import { describe, expect, it } from 'vitest';

const launcher = path.join(import.meta.dirname, 'startServer.js');

/** Exercise the real launcher with child processes replaced by deterministic exits. */
const launch = async (
  env: Record<string, string>,
  failure?: { code: number; script: string },
  stop?: { script: string; signal: string },
) => {
  const commands: string[][] = [];
  const exits: number[] = [];
  const signals: string[][] = [];
  const spawnOptions: Record<string, unknown>[] = [];
  const launcherProcess = new EventEmitter();
  const source = await readFile(launcher, 'utf8');
  const modules: Record<string, unknown> = {
    'node:child_process': {
      spawn: (executable: string, args: string[], options: Record<string, unknown>) => {
        commands.push([executable, ...args]);
        spawnOptions.push(options);
        const child = Object.assign(new EventEmitter(), {
          kill: (signal: string) => signals.push([args[0], signal]),
        });
        queueMicrotask(() => {
          if (stop?.script === args[0]) launcherProcess.emit(stop.signal, stop.signal);
          child.emit('close', args[0] === failure?.script ? failure.code : 0);
        });
        return child;
      },
    },
    'node:dns': { promises: { getServers: () => [] } },
    'node:fs': { existsSync: () => true, promises: { access: async () => undefined } },
    'node:path': { join: (...parts: string[]) => parts.join('/') },
  };
  await vm
    .runInNewContext(source, {
      __dirname: '/app',
      console: { error: () => undefined, log: () => undefined, warn: () => undefined },
      process: Object.assign(launcherProcess, {
        env,
        exit: (code: number) => {
          exits.push(code);
          throw new Error('launcher exited');
        },
      }),
      require: (name: string) =>
        modules[name] ?? { checkDeprecatedAuth: () => undefined, checkGatewayConfig: () => [] },
    })
    .catch((error: Error) => {
      if (error.message !== 'launcher exited') throw error;
    });
  return { commands, exits, launcherProcess, signals, spawnOptions };
};

describe('Docker startup migrations', () => {
  it('finishes PostgreSQL and Elasticsearch migrations before serving requests', async () => {
    const result = await launch({ DATABASE_DRIVER: 'node', FTS_SEARCH_PROVIDER: 'elasticsearch' });
    expect(result.commands).toEqual([
      ['/bin/node', '/app/docker.cjs'],
      ['/bin/node', '/app/fts-search-elasticsearch-reindex.cjs', '--startup', '--yes'],
      ['/bin/node', '/app/dist/standalone.js'],
    ]);
    expect(result.exits).toEqual([]);
  });

  it('runs PostgreSQL first for Elasticsearch even without an explicit driver', async () => {
    const result = await launch({ FTS_SEARCH_PROVIDER: 'elasticsearch' });
    expect(result.commands.map((command) => command[1])).toEqual([
      '/app/docker.cjs',
      '/app/fts-search-elasticsearch-reindex.cjs',
      '/app/dist/standalone.js',
    ]);
  });

  it('supplies the migration telemetry environment when Docker telemetry is enabled', async () => {
    const result = await launch({
      ENABLE_TELEMETRY: '1',
      FTS_SEARCH_PROVIDER: 'elasticsearch',
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector:4318',
    });
    expect(result.commands).toEqual([
      ['/bin/node', '/app/docker.cjs'],
      [
        '/bin/node',
        '/app/fts-search-elasticsearch-reindex.cjs',
        '--startup',
        '--yes',
        '--telemetry-environment=production',
      ],
      ['/bin/node', '/app/dist/standalone.js'],
    ]);
    expect(result.exits).toEqual([]);
  });

  it('keeps PostgreSQL-only startup free of Elasticsearch operations', async () => {
    const result = await launch({ DATABASE_DRIVER: 'node', FTS_SEARCH_PROVIDER: 'pg_search' });
    expect(result.commands.map((command) => command[1])).toEqual([
      '/app/docker.cjs',
      '/app/dist/standalone.js',
    ]);
  });

  it.each(['/app/docker.cjs', '/app/fts-search-elasticsearch-reindex.cjs'])(
    'does not serve requests when %s fails',
    async (script) => {
      const result = await launch(
        { DATABASE_DRIVER: 'node', FTS_SEARCH_PROVIDER: 'elasticsearch' },
        { code: 1, script },
      );
      expect(result.commands.some((command) => command[1] === '/app/dist/standalone.js')).toBe(
        false,
      );
      expect(result.exits).toEqual([1]);
    },
  );
});

describe('Docker stop signals', () => {
  it.each(['SIGTERM', 'SIGINT'])('forwards %s to the running server', async (signal) => {
    const script = '/app/dist/standalone.js';
    const result = await launch({}, undefined, { script, signal });
    expect(result.signals).toEqual([[script, signal]]);
    expect(result.launcherProcess.listenerCount(signal)).toBe(0);
  });

  it.each([
    ['/app/docker.cjs', ['/app/docker.cjs']],
    [
      '/app/fts-search-elasticsearch-reindex.cjs',
      ['/app/docker.cjs', '/app/fts-search-elasticsearch-reindex.cjs'],
    ],
  ])('lets %s finish and exits without starting anything else', async (script, started) => {
    const result = await launch({ FTS_SEARCH_PROVIDER: 'elasticsearch' }, undefined, {
      script,
      signal: 'SIGTERM',
    });
    expect(result.commands.map((command) => command[1])).toEqual(started);
    expect(result.signals).toEqual([]);
    expect(result.exits).toEqual([0]);
  });

  it('keeps a terminal interrupt from reaching a child twice', async () => {
    const result = await launch({ FTS_SEARCH_PROVIDER: 'elasticsearch' });
    expect(result.spawnOptions).toHaveLength(3);
    expect(result.spawnOptions.every((options) => options.detached === true)).toBe(true);
  });
});
