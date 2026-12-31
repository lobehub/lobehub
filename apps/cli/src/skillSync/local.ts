import { readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';

import { LOCAL_SKILL_DIRS } from '@lobechat/heterogeneous-agents/localSkillAgents';
import { extractSkillTitle } from '@lobechat/utils/skillTitle';

import { fingerprint, isWithin, readFrontMatter, readSkillFolder, SKILL_MD } from './package';

/** Claude Code downloads the skills of a claude.ai account into this one itself. */
const CLAUDE_SYNCED_DIR = 'synced';

export interface LocalSkill {
  description?: string;
  /** The folder as the agent sees it. */
  dir: string;
  /** Set when the folder is a link to somewhere else, such as a project's repository. */
  linkTarget?: string;
  name: string;
  /** Every entry that shows this folder: `folder` is what holds it, with links resolved. */
  places: SkillPlace[];
  /** The folder with links resolved: one skill linked into several agents is one skill. */
  realDir: string;
  /** The first-level heading of its `SKILL.md`. */
  title?: string;
}

export interface SkillPlace {
  /** The entry in it, usually the skill's folder name. */
  entry: string;
  folder: string;
}

const readLocalSkill = async (
  dir: string,
  roots: string[],
): Promise<Omit<LocalSkill, 'places'> | undefined> => {
  try {
    const realDir = await realpath(dir);
    const skillMd = await readFile(path.join(realDir, SKILL_MD), 'utf8');
    const { description, name } = readFrontMatter(skillMd);
    const title = extractSkillTitle(skillMd);
    return {
      ...(description && { description }),
      dir,
      ...(!roots.some((root) => isWithin(root, realDir)) && { linkTarget: realDir }),
      name: name ?? path.basename(dir),
      realDir,
      ...(title && { title }),
    };
  } catch {
    return undefined;
  }
};

/**
 * Every skill installed for this user, once each: in the folders agents read, and
 * in `store`, where `lh` keeps the ones it links into them.
 */
export const scanLocalSkills = async (home: string, store: string): Promise<LocalSkill[]> => {
  const present = await Promise.all(
    [...LOCAL_SKILL_DIRS.map((relative) => path.join(home, relative)), store].map(async (dir) => ({
      dir,
      real: await realpath(dir).catch(() => undefined),
    })),
  );
  const roots = present.flatMap(({ real }) => (real ? [real] : []));

  const found = new Map<string, LocalSkill>();
  const seen = new Set<string>();
  for (const { dir, real } of present) {
    // One folder may be a link to another, and then holds the same entries.
    if (!real || seen.has(real)) continue;
    seen.add(real);
    const entries = await readdir(real, { withFileTypes: true }).catch(() => []);
    for (const { name: entry } of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.startsWith('.') || entry === CLAUDE_SYNCED_DIR) continue;
      const skill = await readLocalSkill(path.join(dir, entry), roots);
      if (!skill) continue;
      const place = { entry, folder: real };
      const known = found.get(skill.realDir);
      if (known) known.places.push(place);
      else found.set(skill.realDir, { ...skill, places: [place] });
    }
  }
  return [...found.values()];
};

/** A skill named by its folder, wherever that is. */
export const openLocalSkill = async (dir: string): Promise<LocalSkill> => {
  const resolved = path.resolve(dir);
  const skill = await readLocalSkill(resolved, [await realpath(resolved).catch(() => resolved)]);
  if (!skill) throw new Error(`No ${SKILL_MD} in ${resolved}`);
  return { ...skill, places: [] };
};

export const localFingerprint = async ({ realDir }: Pick<LocalSkill, 'realDir'>): Promise<string> =>
  fingerprint((await readSkillFolder(realDir)).files);
