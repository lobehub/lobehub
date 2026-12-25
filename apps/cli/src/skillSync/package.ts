import { createHash } from 'node:crypto';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

import { safeMatterOptions } from '@lobechat/utils/safeMatterOptions';
import { unzipSync, zipSync } from 'fflate';
import matter from 'gray-matter';

import { createRedactor } from '../utils/terminalEvidence/redact';

/** The files of one skill, by `/`-separated path relative to its folder. */
export type SkillFiles = Map<string, Uint8Array>;

export const SKILL_MD = 'SKILL.md';

/** Matches the limit the server puts on an unpacked package. */
const MAX_PACKAGE_BYTES = 128 * 1024 * 1024;

/** Never part of a skill: version control, installed dependencies and system litter. */
const IGNORED_NAMES = new Set([
  '.DS_Store',
  '.git',
  '.venv',
  'Thumbs.db',
  '__MACOSX',
  '__pycache__',
  'node_modules',
]);
const isIgnored = (relativePath: string) =>
  relativePath.split('/').some((segment) => IGNORED_NAMES.has(segment));

export interface SkillFrontMatter {
  description?: string;
  name?: string;
}

const parseFrontMatter = (raw: string) => {
  const { content, data } = matter(raw, safeMatterOptions);
  return { body: content.trim(), data: data as Record<string, unknown> };
};

export const readFrontMatter = (raw: string): SkillFrontMatter => {
  try {
    const { data } = parseFrontMatter(raw);
    const field = (key: string) =>
      typeof data[key] === 'string' ? (data[key] as string).trim() || undefined : undefined;
    return { description: field('description'), name: field('name') };
  } catch {
    return {};
  }
};

/** `target` is `root` or below it. */
export const isWithin = (root: string, target: string) => {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

export interface ReadSkillResult {
  files: SkillFiles;
  /** Links that lead out of the folder: their targets are not the skill's to share. */
  outsideLinks: string[];
}

/** Reads every file of a skill folder. A link is followed only while it stays inside the folder. */
export const readSkillFolder = async (dir: string): Promise<ReadSkillResult> => {
  const root = await realpath(dir);
  const files: SkillFiles = new Map();
  const outsideLinks: string[] = [];
  let total = 0;

  const visit = async (folder: string, prefix: string, parents: string[]): Promise<void> => {
    const entries = await readdir(folder, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const relativePath = prefix + entry.name;
      if (isIgnored(relativePath)) continue;

      const target = path.join(folder, entry.name);
      let resolved = target;
      if (entry.isSymbolicLink()) {
        const real = await realpath(target).catch(() => undefined);
        if (!real || !isWithin(root, real) || parents.includes(real)) {
          outsideLinks.push(relativePath);
          continue;
        }
        resolved = real;
      }

      const info = await stat(resolved);
      if (info.isDirectory()) {
        await visit(resolved, `${relativePath}/`, [...parents, resolved]);
      } else if (info.isFile()) {
        total += info.size;
        if (total > MAX_PACKAGE_BYTES)
          throw new Error(`The folder is larger than ${MAX_PACKAGE_BYTES / 1024 / 1024} MB`);
        files.set(relativePath, await readFile(resolved));
      }
    }
  };
  await visit(root, '', [root]);
  return { files, outsideLinks };
};

/** Identifies a skill's content, whatever archive or folder it was read from. */
export const fingerprint = (files: SkillFiles): string => {
  const hash = createHash('sha256');
  for (const name of [...files.keys()].sort()) {
    const content = files.get(name)!;
    hash.update(`${name}\0${content.byteLength}\0`).update(content);
  }
  return hash.digest('hex');
};

/** The same files always give the same bytes, so an unchanged skill is stored once. */
export const zipSkill = (files: SkillFiles): Buffer => {
  const mtime = new Date(1980, 0, 1);
  const names = [...files.keys()].sort();
  return Buffer.from(
    zipSync(Object.fromEntries(names.map((name) => [name, [files.get(name)!, { mtime }]]))),
  );
};

const isSafePath = (name: string) =>
  !!name &&
  !/[\0\\]/.test(name) &&
  !/^[a-z]:/i.test(name) &&
  !name.split('/').some((segment) => !segment || segment === '.' || segment === '..');

/** Unpacks an archive whose skill sits at the root or in a folder, as published packages do. */
export const unzipSkill = (bytes: Uint8Array): SkillFiles => {
  let total = 0;
  const entries = unzipSync(bytes, {
    filter: ({ name, originalSize }) => {
      total += originalSize;
      if (total > MAX_PACKAGE_BYTES) throw new Error('The skill package is too large');
      return !name.endsWith('/');
    },
  });
  const skillMd = Object.keys(entries)
    .filter((name) => name === SKILL_MD || name.endsWith(`/${SKILL_MD}`))
    .sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : 1))[0];
  if (!skillMd) throw new Error('The skill package has no SKILL.md');

  const root = skillMd.slice(0, -SKILL_MD.length);
  const files: SkillFiles = new Map();
  for (const [name, content] of Object.entries(entries)) {
    if (!name.startsWith(root)) continue;
    const relativePath = name.slice(root.length);
    if (isIgnored(relativePath)) continue;
    if (!isSafePath(relativePath))
      throw new Error(`The skill package holds an unsafe path: ${JSON.stringify(name)}`);
    files.set(relativePath, content);
  }
  return files;
};

/** Where the library records a skill's origin; not part of its own front matter. */
const LIBRARY_ONLY_FIELDS = new Set(['sourceUrl']);

/**
 * `SKILL.md` as the library has it. The archive keeps the author's own file, but
 * an edit made in the app changes only the stored body and name, so the file is
 * written again when the two no longer agree.
 */
export const currentSkillMd = (
  skill: {
    content: string;
    description: string;
    manifest?: Record<string, unknown> | null;
    name: string;
  },
  archived?: Uint8Array,
): Uint8Array => {
  let fields: Record<string, unknown> | undefined;
  if (archived) {
    try {
      const { body, data } = parseFrontMatter(new TextDecoder().decode(archived));
      const { description, name } = readFrontMatter(new TextDecoder().decode(archived));
      if (body === skill.content.trim() && name === skill.name && description === skill.description)
        return archived;
      // A file without front matter: the library derived its name and description from the body.
      if (Object.keys(data).length === 0 && body === skill.content.trim()) return archived;
      fields = data;
    } catch {
      // Unreadable front matter: write a clean one below.
    }
  }
  fields ??= Object.fromEntries(
    Object.entries(skill.manifest ?? {}).filter(([key]) => !LIBRARY_ONLY_FIELDS.has(key)),
  );
  const { description: _, name: __, ...rest } = fields;
  return new TextEncoder().encode(
    matter.stringify(`\n${skill.content.trim()}\n`, {
      name: skill.name,
      description: skill.description,
      ...rest,
    }),
  );
};

/** What certainly is a credential; a bare `token = …` line in a guide usually is not. */
const CREDENTIAL_RULES = new Set([
  'api-token',
  'env-secret',
  'jwt',
  'private-key',
  'url-credentials',
]);
const PLACEHOLDER_LOGIN = /^[^:]*:(?:pass(?:word|wd)?|secret|x+|\*+|\.+|your.*|[$<[{].*)$/i;
const ENV_FILE = /(?:^|\/)\.env(?:\.[\w-]+)*$/;
const ENV_TEMPLATE = /\.(?:example|sample|template)$/;

/** Files that seem to hold a key or password. Names only: a value is never printed. */
export const findCredentialFiles = (
  files: SkillFiles,
  env: NodeJS.ProcessEnv = process.env,
): string[] => {
  const redactor = createRedactor({ env, homeDir: null, only: CREDENTIAL_RULES });
  const decoder = new TextDecoder();
  return [...files]
    .filter(([name, content]) => {
      if (ENV_FILE.test(name) && !ENV_TEMPLATE.test(name)) return true;
      if (content.subarray(0, 8000).includes(0)) return false;
      const text = decoder.decode(content);
      return redactor
        .find(text)
        .some(
          ({ end, rule, start }) =>
            rule !== 'url-credentials' || !PLACEHOLDER_LOGIN.test(text.slice(start, end)),
        );
    })
    .map(([name]) => name);
};
