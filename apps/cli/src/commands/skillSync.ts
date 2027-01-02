import os from 'node:os';
import path from 'node:path';

import {
  LOCAL_SKILL_AGENT_IDS,
  LOCAL_SKILL_AGENTS,
  type LocalSkillAgentId,
} from '@lobechat/heterogeneous-agents/localSkillAgents';
import { type Command, InvalidArgumentError } from 'commander';
import pc from 'picocolors';

import { getTrpcClient } from '../api/client';
import { resolveWorkspaceId } from '../api/workspace';
import { resolveToken } from '../auth/resolveToken';
import { resolveCliDirName } from '../constants/identity';
import {
  isInstalledFolder,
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
import { resolveUrlBuilder, resourcePath, withUrls } from './resourceUrl';

interface SyncCommandOptions {
  agent?: LocalSkillAgentId[];
  all?: boolean;
  allowSecrets?: boolean;
  dryRun?: boolean;
  force?: boolean;
  includeNew?: boolean;
  json?: boolean;
  message?: string;
  onlyAbsent?: boolean;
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
    store: path.join(cliHome, 'skills'),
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

const agentIds = (value: string, previous: LocalSkillAgentId[] = []): LocalSkillAgentId[] => {
  const known = LOCAL_SKILL_AGENT_IDS.find((id) => id === value);
  if (!known) throw new InvalidArgumentError(`Use one of ${LOCAL_SKILL_AGENT_IDS.join(', ')}.`);
  return [...previous, known];
};

const agentName = (id: string) => LOCAL_SKILL_AGENTS.find((agent) => agent.id === id)?.name ?? id;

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
  linked: pc.green('+'),
  pulled: pc.green('↓'),
  pushed: pc.green('↑'),
  removed: pc.green('−'),
  skipped: pc.dim('–'),
  unchanged: pc.dim('='),
  unlinked: pc.green('−'),
};

/** `url` is the skill's page, for the reply that tells someone about it. */
type LinkedOutcome = SyncOutcome & { url?: string };

const outcomeLine = ({
  action,
  backup,
  dir,
  dryRun,
  name,
  reason,
  url,
  version,
}: LinkedOutcome) => {
  const done = dryRun ? `would be ${action}` : action;
  const at = version ? ` (version ${version})` : '';
  const folder = action === 'pulled' && dir ? ` to ${shortPath(dir)}` : '';
  const kept = backup
    ? `. ${action === 'removed' ? 'The folder' : 'Your copy'} is kept in ${shortPath(backup)}`
    : '';
  return `${MARK[action]} ${pc.bold(name)} ${done}${at}${folder}${reason ? `: ${reason}` : ''}${kept}${url ? `\n  ${pc.dim('URL:')} ${url}` : ''}`;
};

const NEEDS_ATTENTION = new Set<SyncAction>(['blocked', 'conflict', 'failed']);

const report = (outcomes: LinkedOutcome[], options: SyncCommandOptions, empty: string) => {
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

/** `lh skill status | push | pull | link | unlink | remove | sync`: skill folders on this computer and the library. */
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
                // Of several folders with one name, the first says what they are about.
                const about = local ?? entry.installed?.[0];
                const exposed = await sync.exposedFiles(entry);
                return {
                  agents: await sync.accessOf(entry),
                  copies: copies?.length ? copies.map(({ dir }) => dir) : undefined,
                  credentialFiles: local && exposed.get(local.dir),
                  description: about?.description,
                  dir: local?.dir ?? record?.dir,
                  duplicateCredentialFiles:
                    duplicates && exposed.size > 0 ? Object.fromEntries(exposed) : undefined,
                  duplicates,
                  folders: entry.installed?.map((skill) => ({
                    dir: skill.dir,
                    keptAt: isInstalledFolder(skill) ? undefined : skill.realDir,
                  })),
                  id: remote?.id,
                  linkTarget: local?.linkTarget,
                  name,
                  problem,
                  shadows: entry.shadows,
                  state: entry.state,
                  title: about?.title,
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
          await Promise.all(
            entries.map(async (entry) => [
              entry.name,
              STATE_LABEL[entry.state],
              entry.remote?.version ? String(entry.remote.version) : '',
              (await sync.accessOf(entry))
                .flatMap(({ id, on }) => (on ? agentName(id) : []))
                .join(', '),
              folderCell(entry),
            ]),
          ),
          ['NAME', 'STATE', 'VERSION', 'AGENTS', 'FOLDER'],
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
        const linked = outcomes.some(({ id }) => id)
          ? withUrls(outcomes, await resolveUrlBuilder(await getTrpcClient()), ({ id }) =>
              resourcePath.skill(id),
            )
          : outcomes;
        report(
          linked,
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
    .option(
      '--agent <id>',
      `Only for this agent (${LOCAL_SKILL_AGENT_IDS.join(', ')}); repeat it for more`,
      agentIds,
    )
    .option('--force', 'Replace local changes, after backing up the folder')
    .option('--dry-run', 'Show what would be downloaded')
    .option('--json', 'Output JSON')
    .action((names: string[], options: SyncCommandOptions) =>
      run(async () => {
        const outcomes = await (
          await createSync()
        ).pull({ ...options, agents: options.agent, names });
        report(
          outcomes,
          options,
          'No skill is linked to your library yet. Download one with `lh skill pull <name>`, or all with `--all`.',
        );
      }),
    );

  skill
    .command('link <skills...>')
    .description(
      'Give skills to an agent on this computer, downloading the ones that are only in your library',
    )
    .requiredOption(
      '--agent <id>',
      `The agent (${LOCAL_SKILL_AGENT_IDS.join(', ')}); repeat it for more`,
      agentIds,
    )
    .option('--dry-run', 'Show what would change')
    .option('--json', 'Output JSON')
    .action((names: string[], options: SyncCommandOptions) =>
      run(async () => {
        const sync = await createSync();
        report(await sync.link(names, options.agent!, { dryRun: options.dryRun }), options, '');
      }),
    );

  skill
    .command('unlink <skills...>')
    .description(
      'Take skills away from an agent on this computer. They stay in ~/.lobehub/skills and in your library',
    )
    .requiredOption(
      '--agent <id>',
      `The agent (${LOCAL_SKILL_AGENT_IDS.join(', ')}); repeat it for more`,
      agentIds,
    )
    .option(
      '--only-absent',
      'Only for skills that are not on this computer: keeps an automatic sync from downloading them',
    )
    .option('--dry-run', 'Show what would change')
    .option('--json', 'Output JSON')
    .action((names: string[], options: SyncCommandOptions) =>
      run(async () => {
        const sync = await createSync();
        const { agent, dryRun, onlyAbsent } = options;
        report(await sync.unlink(names, agent!, { dryRun, onlyAbsent }), options, '');
      }),
    );

  skill
    .command('remove <skills...>')
    .description(
      'Remove skills from this computer, by name or folder. Folders move to ~/.lobehub/skill-backups, and your library keeps the skill (see `delete`)',
    )
    .option('--dry-run', 'Show what would be removed')
    .option('--json', 'Output JSON')
    .action((names: string[], options: SyncCommandOptions) =>
      run(async () => {
        const sync = await createSync();
        report(await sync.remove(names, { dryRun: options.dryRun }), options, '');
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
