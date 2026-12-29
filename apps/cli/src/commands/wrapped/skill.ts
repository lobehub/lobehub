import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import type { Command } from 'commander';
import pc from 'picocolors';

import { cliVersion } from '../../pkg';
import { outputJson } from '../../utils/format';
import { AGENTS_SKILLS_DIR, linkHarnessSkills, type LinkResult } from '../../utils/skillWiring';
import { wrappedSkillBody, wrappedSkillDescription } from './skillContent';

export const WRAPPED_SKILL_ID = 'lobehub-wrapped';

const VERSION_LINE = /^\s+version:\s*["']?(\d+)\.(\d+)\.(\d+)/m;

const renderSkill = (version: string) =>
  [
    '---',
    `name: ${WRAPPED_SKILL_ID}`,
    `description: ${JSON.stringify(wrappedSkillDescription)}`,
    'metadata:',
    `  version: ${JSON.stringify(version)}`,
    '---',
    '',
    wrappedSkillBody,
  ].join('\n');

const versionParts = (text: string) => {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(text);
  return match ? match.slice(1).map(Number) : undefined;
};

const readInstalledVersion = async (skillFile: string): Promise<string | undefined> => {
  try {
    const content = await readFile(skillFile, 'utf8');
    const match = VERSION_LINE.exec(content);
    return match ? match.slice(1, 4).join('.') : undefined;
  } catch {
    return undefined;
  }
};

const isNewer = (installed: string | undefined, current: string) => {
  const a = installed && versionParts(installed);
  const b = versionParts(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
};

const listFiles = async (directory: string): Promise<string[]> => {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    const nested = await Promise.all(
      entries.map(async (entry) => {
        const entryPath = path.join(directory, entry.name);
        return entry.isDirectory() ? listFiles(entryPath) : [entryPath];
      }),
    );
    return nested.flat();
  } catch {
    return [];
  }
};

const printLinks = (links: LinkResult[]) => {
  const arrow = pc.dim('  ↳');
  for (const link of links) {
    if (link.kind === 'linked' || link.kind === 'linked-single')
      console.log(`${arrow} linked ${link.link} → ${pc.dim(link.target)}`);
    else if (link.kind === 'already')
      console.log(`${arrow} ${pc.dim(`${link.link} already linked`)}`);
    else if (link.kind === 'skipped')
      console.log(`${arrow} ${pc.yellow(`skipped ${link.link}: ${link.reason}`)}`);
    else
      console.log(
        `${arrow} ${pc.dim('no harness dirs detected — agents that read .agents/skills pick it up automatically')}`,
      );
  }
};

interface SkillInitOptions {
  dir?: string;
  json?: boolean;
}

const initSkillAction = async (options: SkillInitOptions) => {
  const baseDir = options.dir ? path.resolve(options.dir) : process.cwd();
  const skillDir = path.join(baseDir, AGENTS_SKILLS_DIR, WRAPPED_SKILL_ID);
  const skillFile = path.join(skillDir, 'SKILL.md');

  const stat = await lstat(skillDir).catch(() => null);
  if (stat?.isSymbolicLink()) {
    throw new Error(
      `${skillDir} is a symbolic link; remove it or point --dir at the directory that owns the skill`,
    );
  }

  const installed = await readInstalledVersion(skillFile);
  if (isNewer(installed, cliVersion)) {
    const result = {
      dir: skillDir,
      installedVersion: installed,
      links: [] as LinkResult[],
      removed: [] as string[],
      skill: WRAPPED_SKILL_ID,
      status: 'newer-installed' as const,
      version: cliVersion,
      written: [] as string[],
    };
    if (options.json) return outputJson(result);
    console.log(
      `${pc.yellow('!')} ${WRAPPED_SKILL_ID} v${installed} is already installed and this lh is v${cliVersion}; nothing changed`,
    );
    return;
  }

  const existingFiles = await listFiles(skillDir);
  const removed: string[] = [];
  for (const file of existingFiles) {
    if (file === skillFile) continue;
    await rm(file, { force: true });
    removed.push(path.relative(skillDir, file).split(path.sep).join('/'));
  }

  await mkdir(skillDir, { recursive: true });
  await writeFile(skillFile, renderSkill(cliVersion), 'utf8');

  const links = linkHarnessSkills(baseDir, WRAPPED_SKILL_ID);
  const result = {
    dir: skillDir,
    links,
    removed,
    skill: WRAPPED_SKILL_ID,
    status: installed ? ('updated' as const) : ('installed' as const),
    version: cliVersion,
    written: ['SKILL.md'],
  };

  if (options.json) return outputJson(result);
  console.log(
    `${pc.green('✓')} ${installed ? 'Updated' : 'Installed'} ${pc.bold(WRAPPED_SKILL_ID)} v${cliVersion} at ${pc.dim(skillDir)}`,
  );
  printLinks(links);
};

export const registerWrappedSkillSubcommand = (wrappedCmd: Command) => {
  const skillCmd = wrappedCmd
    .command('skill')
    .description('Install or manage the local-agent Wrapped skill for coding agents');

  skillCmd
    .command('init')
    .description(
      `Install ${WRAPPED_SKILL_ID} into .agents/skills and link detected agent harnesses`,
    )
    .option('--dir <path>', 'Target directory containing .agents/skills (defaults to cwd)')
    .option('--json', 'Output installation result as JSON')
    .action(initSkillAction);
};
