import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { Command } from 'commander';
import pc from 'picocolors';

import { resolveWorkspaceId } from '../api/workspace';
import { resolveWorkspaceRef } from '../api/workspaceRef';
import { resolveToken } from '../auth/resolveToken';
import { resolveCachedDeviceTarget, warmDeviceTargetCache } from '../device/cachedTarget';
import {
  pooledCopyRemoteFile,
  pooledEditRemoteFile,
  pooledReadRemoteFiles,
  pooledWriteRemoteFile,
} from '../device/rbepPool';
import { readSessionDevice, writeSessionDevice } from '../device/sessionDevice';
import { outputJson } from '../utils/format';
import { log } from '../utils/logger';

interface SharedDeviceFsOptions {
  cwd?: string;
  device?: string;
  gateway?: string;
  json?: boolean;
  workspace?: string;
}

const readStdinUtf8 = async (): Promise<string> => {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString('utf8');
};

const resolveTargetContext = async (options: SharedDeviceFsOptions) => {
  const session = readSessionDevice();
  const deviceId = options.device?.trim() || session?.deviceId;
  if (!deviceId) {
    log.error(
      'No device for this conversation yet. Pass `--device <deviceId>` (ids from `lh device list`) or set one with `lh device use <deviceId>`.',
    );
    process.exit(2);
  }

  const sameAsSession = session?.deviceId === deviceId;
  const cwd = options.cwd ?? (sameAsSession ? session?.cwd : undefined);
  const explicitWorkspace = options.workspace ?? (sameAsSession ? session?.workspaceId : undefined);
  const workspaceId = resolveWorkspaceId(await resolveWorkspaceRef(explicitWorkspace));

  const auth = await resolveToken({});
  const target = await resolveCachedDeviceTarget({
    auth,
    deviceId,
    gatewayOverride: options.gateway,
    workspaceId,
  });
  if (!target.ok) {
    log.error(target.detail);
    if (target.fix) log.error(target.fix);
    process.exit(1);
  }

  return {
    cacheEntries: target.cacheEntries,
    cwd,
    deviceId,
    gatewayUrl: target.gatewayUrl,
    onConnected: options.device
      ? () =>
          writeSessionDevice(deviceId, {
            ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
            ...(options.workspace !== undefined ? { workspaceId } : {}),
          })
      : undefined,
    token: target.token,
    workspaceId: target.workspaceId,
  };
};

const addSharedDeviceFsOptions = (cmd: Command): Command =>
  cmd
    .option('-d, --device <deviceId>', 'Target device ID (defaults to this conversation’s device)')
    .option('--cwd <dir>', 'Base directory on the remote device for relative paths')
    .option('--gateway <url>', 'Device gateway URL override')
    .option('--workspace <id|slug>', 'Reach the device through this workspace context')
    .option('--json', 'Output structured JSON');

export function registerDeviceFsCommands(device: Command) {
  // ── read ──────────────────────────────────────────────

  addSharedDeviceFsOptions(
    device
      .command('read <paths...>')
      .description(
        'Read one or more files or directories from a connected device over RBEP without spawning a shell (images and PDFs are fetched to a local temp path)',
      )
      .option('--offset <line>', 'First line to read (1-indexed)', (v) => Number.parseInt(v, 10))
      .option('--limit <lines>', 'Maximum lines per file (default 500)', (v) =>
        Number.parseInt(v, 10),
      )
      .option('--raw', 'Output raw file text without line numbers')
      .option('--image-dir <dir>', 'Local directory to save fetched image files'),
  ).action(
    async (
      paths: string[],
      options: SharedDeviceFsOptions & {
        imageDir?: string;
        limit?: number;
        offset?: number;
        raw?: boolean;
      },
    ) => {
      const ctx = await resolveTargetContext(options);
      try {
        const results = await pooledReadRemoteFiles(ctx, paths, {
          imageDir: options.imageDir,
          limit: options.limit,
          offset: options.offset,
          raw: options.raw,
        });
        await warmDeviceTargetCache(ctx.cacheEntries);

        if (options.json) {
          outputJson(results.length === 1 ? results[0] : results);
          if (results.some((r) => r.kind === 'error')) process.exit(1);
          return;
        }

        let failed = false;
        const multiple = results.length > 1;
        for (const item of results) {
          if (multiple) {
            process.stdout.write(`${pc.bold(`==> ${item.path} <==`)}\n`);
          }
          if (item.kind === 'error') {
            failed = true;
            log.error(`${item.path}: ${item.error}`);
            continue;
          }
          if (item.kind === 'binary') {
            log.warn(`${item.path}: ${item.error}`);
            continue;
          }
          if (item.kind === 'image') {
            process.stdout.write(
              `Image fetched from remote device (${item.bytes} bytes): ${item.localImagePath}\n`,
            );
            continue;
          }
          if (item.kind === 'document') {
            process.stdout.write(
              `Document fetched from remote device (${item.bytes} bytes): ${item.localFilePath}\n`,
            );
            continue;
          }
          if (item.kind === 'directory') {
            if (item.content) process.stdout.write(item.content);
            if (item.truncated) {
              process.stdout.write(
                pc.dim(
                  `... showing ${item.entries?.length ?? 0} of ${item.totalEntries ?? 0} entries\n`,
                ),
              );
            }
            continue;
          }
          if (item.content) process.stdout.write(item.content);
          if (item.truncated) {
            process.stdout.write(
              pc.dim(
                `... showing lines ${item.startLine}-${item.endLine} of ${item.totalLines} (pass --offset ${(item.endLine ?? 0) + 1} for more)\n`,
              ),
            );
          }
        }
        if (failed) process.exit(1);
      } catch (err) {
        log.error((err as Error).message);
        process.exit(1);
      }
    },
  );

  // ── edit ──────────────────────────────────────────────

  addSharedDeviceFsOptions(
    device
      .command('edit <path>')
      .description(
        'Apply an exact search-and-replace edit to a remote file and print a unified diff (accepts --old/--new, --old-file/--new-file, or JSON on stdin)',
      )
      .option('--old <text>', 'Exact text to replace')
      .option('--new <text>', 'Replacement text')
      .option('--old-file <localPath>', 'Read exact text to replace from a local file')
      .option('--new-file <localPath>', 'Read replacement text from a local file')
      .option('--all', 'Replace all occurrences instead of requiring a unique match')
      .option('--dry-run', 'Show the unified diff without modifying the remote file'),
  ).action(
    async (
      targetPath: string,
      options: SharedDeviceFsOptions & {
        all?: boolean;
        dryRun?: boolean;
        new?: string;
        newFile?: string;
        old?: string;
        oldFile?: string;
      },
    ) => {
      let oldString =
        options.oldFile !== undefined ? readFileSync(options.oldFile, 'utf8') : options.old;
      let newString =
        options.newFile !== undefined ? readFileSync(options.newFile, 'utf8') : options.new;
      let replaceAll = Boolean(options.all);

      if (oldString === undefined && newString === undefined && !process.stdin.isTTY) {
        const raw = await readStdinUtf8();
        try {
          const parsed = JSON.parse(raw) as {
            new?: unknown;
            old?: unknown;
            replaceAll?: unknown;
          };
          if (typeof parsed.old !== 'string' || typeof parsed.new !== 'string') {
            log.error(
              'Stdin JSON must be `{ "old": "...", "new": "...", "replaceAll"?: boolean }`.',
            );
            process.exit(2);
            return;
          }
          oldString = parsed.old;
          newString = parsed.new;
          if (parsed.replaceAll === true) replaceAll = true;
        } catch (err) {
          log.error(`Invalid JSON on stdin: ${(err as Error).message}`);
          process.exit(2);
          return;
        }
      }

      if (oldString === undefined || newString === undefined) {
        log.error(
          'Provide both --old and --new (or --old-file/--new-file, or pipe `{"old":"...","new":"..."}` on stdin).',
        );
        process.exit(2);
        return;
      }

      const ctx = await resolveTargetContext(options);
      try {
        const result = await pooledEditRemoteFile(ctx, targetPath, {
          dryRun: options.dryRun,
          newString: newString!,
          oldString: oldString!,
          replaceAll,
        });
        await warmDeviceTargetCache(ctx.cacheEntries);
        if (options.json) {
          outputJson(result);
          return;
        }
        if (result.diff) process.stdout.write(result.diff);
      } catch (err) {
        log.error((err as Error).message);
        process.exit(1);
      }
    },
  );

  // ── write ─────────────────────────────────────────────

  addSharedDeviceFsOptions(
    device
      .command('write <path>')
      .description(
        'Write a file on a connected device over RBEP (reads stdin by default, or --content / --from <localPath>)',
      )
      .option('--content <text>', 'Text content to write')
      .option('--from <localPath>', 'Read bytes from a local file instead of stdin')
      .option('--append', 'Append to the remote file if it already exists')
      .option('--no-mkdir', 'Do not create missing parent directories'),
  ).action(
    async (
      targetPath: string,
      options: SharedDeviceFsOptions & {
        append?: boolean;
        content?: string;
        from?: string;
        mkdir?: boolean;
      },
    ) => {
      let content: string | Uint8Array | undefined;
      let contentFilePath: string | undefined;
      if (options.from !== undefined) {
        contentFilePath = path.resolve(options.from);
      } else if (options.content !== undefined) {
        content = options.content;
      } else if (!process.stdin.isTTY) {
        content = await readStdinUtf8();
      } else {
        log.error('Provide content via stdin, --content <text>, or --from <localPath>.');
        process.exit(2);
        return;
      }

      const ctx = await resolveTargetContext(options);
      try {
        const result = await pooledWriteRemoteFile(ctx, targetPath, {
          append: options.append,
          ...(contentFilePath ? { contentFilePath } : { content }),
          mkdir: options.mkdir,
        });
        await warmDeviceTargetCache(ctx.cacheEntries);
        if (options.json) {
          outputJson(result);
          return;
        }
        const verb = result.appended ? 'Appended' : result.created ? 'Created' : 'Wrote';
        console.log(`${pc.green('✓')} ${verb} ${result.path} (${result.bytes} bytes)`);
      } catch (err) {
        log.error((err as Error).message);
        process.exit(1);
      }
    },
  );

  // ── cp ────────────────────────────────────────────────

  addSharedDeviceFsOptions(
    device
      .command('cp <src> <dst>')
      .description(
        'Copy a file between this machine and a connected device over RBEP (prefix the remote side with `remote:`, e.g. `lh device cp remote:img.png ./img.png`)',
      ),
  ).action(async (src: string, dst: string, options: SharedDeviceFsOptions) => {
    const ctx = await resolveTargetContext(options);
    try {
      const result = await pooledCopyRemoteFile(ctx, src, dst);
      await warmDeviceTargetCache(ctx.cacheEntries);
      if (options.json) {
        outputJson(result);
        return;
      }
      console.log(`${pc.green('✓')} Copied ${result.src} -> ${result.dst} (${result.bytes} bytes)`);
    } catch (err) {
      log.error((err as Error).message);
      process.exit(1);
    }
  });
}
