import os from 'node:os';
import path from 'node:path';

import type { Command } from 'commander';
import pc from 'picocolors';

import { getTrpcClient } from '../api/client';
import { resolveWorkspaceId } from '../api/workspace';
import { resolveToken } from '../auth/resolveToken';
import { resolveCliDirName } from '../constants/identity';
import {
  type SkillEntry,
  type SkillState,
  SkillSync,
  type SyncAction,
  type SyncOutcome,
} from '../skillSync';
import { createSkillLibrary } from '../skillSync/remote';
import { SyncState } from '../skillSync/state';
import { outputJson, printTable } from '../utils/format';
import { log } from '../utils/logger';

interface SyncCommandOptions {
  all?: boolean;
  allowSecrets?: boolean;
  dryRun?: boolean;
  force?: boolean;
  includeNew?: boolean;
  json?: boolean;
  message?: string;
}

const createSync = async () => {
  const home = os.homedir();
  const cliHome = path.join(home, resolveCliDirName());
  // Asks the server whose API key it is: a link made under one account must never
  // vouch for another account's skill of the same name.
  const { serverUrl, userId } = await resolveToken({});
  const scope = [serverUrl, `user:${userId}`, resolveWorkspaceId() ?? 'personal'].join('#');
  return new SkillSync({
    backupRoot: path.join(cliHome, 'skill-backups'),
    home,
    library: createSkillLibrary(await getTrpcClient()),
    state: new SyncState(path.join(cliHome, 'skill-sync'), scope),
  });
};

const STATE_LABEL: Record<SkillState, string> = {
  'cloud-changes': 'newer in the library (pull)',
  'cloud-only': 'only in the library',
  'conflict': 'conflict',
  'deleted-in-cloud': 'deleted from the library',
  'duplicate': 'several folders, one name',
  'local-changes': 'changed here (push)',
  'local-only': 'only on this computer',
  'missing-locally': 'removed from this computer',
  'synced': 'in sync',
  'unreadable': 'cannot be read',
};

/** `~/…`, as the reader would type it. */
const shortPath = (dir: string) => {
  const home = os.homedir();
  return dir === home || dir.startsWith(home + path.sep) ? `~${dir.slice(home.length)}` : dir;
};

const folderCell = ({ copies = [], duplicates, local, record }: SkillEntry) => {
  if (duplicates) return duplicates.map(shortPath).join(', ');
  if (!local) return record && !record.external ? shortPath(record.dir) : '';
  const target = local.linkTarget ? ` → ${shortPath(local.linkTarget)}` : '';
  return [shortPath(local.dir) + target, ...copies.map(({ dir }) => shortPath(dir))].join(', ');
};

const MARK: Record<SyncAction, string> = {
  blocked: pc.red('✗'),
  conflict: pc.yellow('!'),
  failed: pc.red('✗'),
  pulled: pc.green('↓'),
  pushed: pc.green('↑'),
  skipped: pc.dim('–'),
  unchanged: pc.dim('='),
};

const outcomeLine = ({ action, backup, dir, dryRun, name, reason, version }: SyncOutcome) => {
  const done = dryRun ? `would be ${action}` : action;
  const at = version ? ` (version ${version})` : '';
  const folder = action === 'pulled' && dir ? ` to ${shortPath(dir)}` : '';
  const kept = backup ? `. Your copy is kept in ${shortPath(backup)}` : '';
  return `${MARK[action]} ${pc.bold(name)} ${done}${at}${folder}${reason ? `: ${reason}` : ''}${kept}`;
};

const NEEDS_ATTENTION = new Set<SyncAction>(['blocked', 'conflict', 'failed']);

const report = (outcomes: SyncOutcome[], options: SyncCommandOptions, empty: string) => {
  if (outcomes.some(({ action }) => NEEDS_ATTENTION.has(action))) process.exitCode = 1;
  if (options.json) {
    outputJson(outcomes);
    return;
  }
  if (outcomes.length === 0) {
    console.log(empty);
    return;
  }
  const quiet = outcomes.filter(({ action }) => action === 'unchanged').length;
  for (const outcome of outcomes) {
    if (outcome.action !== 'unchanged' || outcomes.length === 1) console.log(outcomeLine(outcome));
  }
  if (quiet > 0 && outcomes.length > 1) console.log(pc.dim(`${quiet} already in sync`));
  if (outcomes.some(({ action }) => action === 'conflict'))
    console.log(
      pc.dim(
        '\nTo settle a conflict, keep one side: `lh skill push <name> --force` keeps yours (the library keeps the other in its history), `lh skill pull <name> --force` keeps the library’s (your folder is backed up).',
      ),
    );
};

const run = async (action: () => Promise<void>) => {
  try {
    await action();
  } catch (error) {
    log.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
};

/** `lh skill status | push | pull | sync`: skill folders on this computer and the library. */
export const registerSkillSyncCommands = (skill: Command) => {
  skill
    .command('status')
    .description('Compare the skills on this computer with your library')
    .option('--json', 'Output JSON')
    .action((options: SyncCommandOptions) =>
      run(async () => {
        const sync = await createSync();
        const entries = await sync.status();
        if (options.json) {
          // LobeHub Desktop reads this: see the desktop-cli-compat skill before changing it.
          outputJson(
            await Promise.all(
              entries.map(async (entry) => {
                const { copies, duplicates, local, name, problem, record, remote } = entry;
                const credentialFiles = await sync.exposedFiles(entry);
                return {
                  copies: copies?.length ? copies.map(({ dir }) => dir) : undefined,
                  credentialFiles: credentialFiles.length > 0 ? credentialFiles : undefined,
                  description: local?.description,
                  dir: local?.dir ?? record?.dir,
                  duplicates,
                  id: remote?.id,
                  linkTarget: local?.linkTarget,
                  name,
                  problem,
                  shadows: entry.shadows,
                  state: entry.state,
                  version: remote?.version,
                };
              }),
            ),
          );
          return;
        }
        if (entries.length === 0) {
          console.log('No skills here or in your library.');
          return;
        }
        printTable(
          entries.map((entry) => [
            entry.name,
            STATE_LABEL[entry.state],
            entry.remote?.version ? String(entry.remote.version) : '',
            folderCell(entry),
          ]),
          ['NAME', 'STATE', 'VERSION', 'FOLDER'],
        );
      }),
    );

  skill
    .command('push [skills...]')
    .description(
      'Upload skills from this computer to your library, by name or folder. Without any, uploads the changed ones already in sync',
    )
    .option('--all', 'Upload every skill on this computer')
    .option('-m, --message <note>', 'Note shown in the version history')
    .option('--force', 'Upload even if the library has a newer or different version')
    .option('--allow-secrets', 'Upload even if a file seems to hold a key or password')
    .option('--dry-run', 'Show what would be uploaded')
    .option('--json', 'Output JSON')
    .action((names: string[], options: SyncCommandOptions) =>
      run(async () => {
        const outcomes = await (
          await createSync()
        ).push({ ...options, names, note: options.message });
        report(
          outcomes,
          options,
          'No skill is linked to your library yet. Upload one with `lh skill push <name>`, or all with `--all`.',
        );
      }),
    );

  skill
    .command('pull [skills...]')
    .description(
      'Download skills from your library to this computer, for Claude Code, Codex and other agents. Without any, updates the ones already in sync',
    )
    .option('--all', 'Download every skill in your library')
    .option('--force', 'Replace local changes, after backing up the folder')
    .option('--dry-run', 'Show what would be downloaded')
    .option('--json', 'Output JSON')
    .action((names: string[], options: SyncCommandOptions) =>
      run(async () => {
        const outcomes = await (await createSync()).pull({ ...options, names });
        report(
          outcomes,
          options,
          'No skill is linked to your library yet. Download one with `lh skill pull <name>`, or all with `--all`.',
        );
      }),
    );

  skill
    .command('sync')
    .description('Push local changes and pull library changes of the skills already in sync')
    .option('--include-new', 'Also download library skills this computer never had')
    .option('--dry-run', 'Show what would change')
    .option('--json', 'Output JSON')
    .action((options: SyncCommandOptions) =>
      run(async () => {
        const outcomes = await (await createSync()).sync(options);
        report(
          outcomes,
          options,
          'No skill is linked to your library yet. Start with `lh skill push <name>` or `lh skill pull <name>`.',
        );
      }),
    );
};
