import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const MANIFEST_FILENAME = 'lhm.plugin.json';

export const IDENTIFIER_REGEX = /^[\da-z][\d_a-z-]*$/;

export const PLUGIN_CATEGORIES = [
  'business',
  'developer',
  'gaming-entertainment',
  'health-wellness',
  'lifestyle',
  'media-generate',
  'news',
  'productivity',
  'science-education',
  'social',
  'stocks-finance',
  'tools',
  'travel-transport',
  'weather',
  'web-search',
] as const;

export type PluginCategory = (typeof PLUGIN_CATEGORIES)[number];

const PLUGIN_CATEGORY_SET = new Set<string>(PLUGIN_CATEGORIES);

export interface PluginLocalization {
  description?: string;
  locale: string;
  name?: string;
  summary?: string;
  tags?: string[];
}

export interface PluginManifest {
  author?: string;
  authorUrl?: string;
  category?: string;
  cloudEndpoint?: string;
  description?: string;
  homepage?: string;
  icon?: string;
  identifier: string;
  localizations?: PluginLocalization[];
  name: string;
  prompts?: Array<Record<string, unknown>>;
  resources?: Array<Record<string, unknown>>;
  tags?: string[];
  tools?: Array<Record<string, unknown>>;
  version: string;
}

export interface GitHubRepository {
  fullName: string;
  owner: string;
  repo: string;
  url: string;
}

export interface DiscoveredProjectMetadata {
  author?: string;
  authorUrl?: string;
  cloudEndpoint?: string;
  description?: string;
  github?: GitHubRepository;
  homepage?: string;
  icon?: string;
  name?: string;
  packageName?: string;
  serverRegistryName?: string;
  sources: string[];
  tags?: string[];
  version?: string;
}

export interface ManifestValidationResult {
  errors: string[];
  warnings: string[];
}

export interface ManifestRefreshDiff {
  addedTools: string[];
  promptsAfter: number;
  promptsBefore: number;
  removedTools: string[];
  resourcesAfter: number;
  resourcesBefore: number;
  toolsAfter: number;
  toolsBefore: number;
  versionFrom?: string;
  versionTo?: string;
}

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

export const getValidHttpUrl = (value: unknown): string | undefined => {
  const candidate = nonEmptyString(value);
  if (!candidate) return undefined;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? candidate : undefined;
  } catch {
    return undefined;
  }
};

const isPrivateIpv4 = (ip: string): boolean => {
  const parts = ip.split('.').map((segment) => Number.parseInt(segment, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
};

const isPrivateIpv6 = (ip: string): boolean => {
  const lower = ip.toLowerCase();
  if (lower === '::' || lower === '::1') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true;
  if (
    lower.startsWith('fe8') ||
    lower.startsWith('fe9') ||
    lower.startsWith('fea') ||
    lower.startsWith('feb')
  ) {
    return true;
  }
  const v4Mapped = lower.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Mapped) return isPrivateIpv4(v4Mapped[1]);
  return false;
};

/**
 * Detect loopback, private-LAN, or local-only hostnames so local dev URLs
 * (such as `http://localhost:7777/mcp`) are never written to or published as a
 * public Market `cloudEndpoint`.
 */
export const isLocalOrPrivateHttpUrl = (rawUrl: string): boolean => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  const host = parsed.hostname.toLowerCase().replaceAll(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'host.docker.internal'
  ) {
    return true;
  }

  const ipVersion = isIP(host);
  if (ipVersion === 4) return isPrivateIpv4(host);
  if (ipVersion === 6) return isPrivateIpv6(host);
  return false;
};

export const normalizePluginIdentifier = (value: string): string =>
  value
    .toLowerCase()
    .replace(/^@/, '')
    .replaceAll('/', '-')
    .replaceAll(/[^\d_a-z-]+/g, '-')
    .replaceAll(/-{2,}/g, '-')
    .replace(/^[^\da-z]+/, '')
    .replace(/[_-]+$/, '');

export const parseGitHubRepository = (value?: string): GitHubRepository | undefined => {
  const raw = nonEmptyString(value);
  if (!raw) return undefined;

  const normalized = raw
    .replace(/^git\+/, '')
    .replace(/^github:/i, 'https://github.com/')
    .replace(/^ssh:\/\/git@github\.com\//i, 'https://github.com/')
    .replace(/^git@github\.com:/i, 'https://github.com/');

  const match = normalized.match(
    /^https?:\/\/(?:www\.)?github\.com\/([^/\s#?]+)\/([^/\s#?]+?)(?:\.git)?(?:\/(?:tree|blob)\/.*|\/)?(?:[?#].*)?$/i,
  );
  if (!match) return undefined;

  const owner = match[1];
  const repo = match[2];
  return {
    fullName: `${owner}/${repo}`,
    owner,
    repo,
    url: `https://github.com/${owner}/${repo}`,
  };
};

// ── Project Metadata Readers ────────────────────────────────────────────────

const readJsonFile = async (filePath: string): Promise<Record<string, unknown> | undefined> => {
  try {
    const parsed: unknown = JSON.parse(await readFile(filePath, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return undefined;
  } catch {
    return undefined;
  }
};

const readGitOriginRemote = async (directory: string): Promise<string | undefined> => {
  try {
    const { stdout } = await execFileAsync('git', [
      '-C',
      directory,
      'config',
      '--get',
      'remote.origin.url',
    ]);
    return nonEmptyString(stdout);
  } catch {
    return undefined;
  }
};

const parseTomlStringValue = (raw: string): string | undefined => {
  const trimmed = raw.trim();
  const doubleQuoted = trimmed.match(/^"((?:[^"\\]|\\.)*)"/);
  if (doubleQuoted) {
    return doubleQuoted[1].replaceAll('\\"', '"').replaceAll('\\\\', '\\').trim() || undefined;
  }
  const singleQuoted = trimmed.match(/^'([^']*)'/);
  if (singleQuoted) return singleQuoted[1].trim() || undefined;
  return undefined;
};

const parseTomlStringArray = (raw: string): string[] => {
  const items: string[] = [];
  const regex = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;
  let match = regex.exec(raw);
  while (match) {
    const value = (match[1] ?? match[2] ?? '').trim();
    if (value) items.push(value);
    match = regex.exec(raw);
  }
  return items;
};

export interface PyprojectMetadata {
  author?: string;
  description?: string;
  homepage?: string;
  keywords?: string[];
  name?: string;
  repository?: string;
  version?: string;
}

/**
 * Lightweight `[project]` and `[project.urls]` extractor for Python MCP servers
 * (`pyproject.toml`), avoiding a heavyweight TOML parser dependency in the CLI.
 */
export const parsePyprojectToml = (content: string): PyprojectMetadata => {
  const result: PyprojectMetadata = {};
  let section = '';
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#')) continue;

    const sectionMatch = line.match(/^\[([^\]]+)]$/);
    if (sectionMatch) {
      section = sectionMatch[1].trim().toLowerCase();
      continue;
    }

    const kvMatch = line.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
    if (!kvMatch) continue;
    const key = kvMatch[1].toLowerCase();
    let valueText = kvMatch[2].trim();

    // Collect multi-line bracketed arrays (keywords = [...], authors = [...])
    if (valueText.startsWith('[') && !valueText.includes(']')) {
      while (i + 1 < lines.length && !valueText.includes(']')) {
        i++;
        valueText += ` ${lines[i].trim()}`;
      }
    }

    if (section === 'project') {
      if (key === 'name') result.name = parseTomlStringValue(valueText);
      else if (key === 'version') result.version = parseTomlStringValue(valueText);
      else if (key === 'description') result.description = parseTomlStringValue(valueText);
      else if (key === 'keywords') {
        const keywords = parseTomlStringArray(valueText);
        if (keywords.length > 0) result.keywords = keywords;
      } else if (key === 'authors') {
        const nameMatch = valueText.match(/name\s*=\s*(?:"([^"]+)"|'([^']+)')/);
        const author = (nameMatch?.[1] ?? nameMatch?.[2])?.trim();
        if (author) result.author = author;
      }
    } else if (section === 'project.urls') {
      const url = parseTomlStringValue(valueText);
      if (!url) continue;
      if (key === 'homepage') result.homepage = url;
      else if (key === 'repository' || key === 'source' || key === 'source-code') {
        result.repository ??= url;
      }
    }
  }

  return result;
};

const readPyprojectToml = async (directory: string): Promise<PyprojectMetadata | undefined> => {
  try {
    const content = await readFile(path.join(directory, 'pyproject.toml'), 'utf8');
    return parsePyprojectToml(content);
  } catch {
    return undefined;
  }
};

const extractPackageAuthor = (author: unknown): { name?: string; url?: string } => {
  if (typeof author === 'string') {
    return { name: nonEmptyString(author.replace(/\s*<[^>]*>.*$/, '')) };
  }
  if (author && typeof author === 'object' && !Array.isArray(author)) {
    const obj = author as Record<string, unknown>;
    return {
      name: nonEmptyString(obj.name),
      url: getValidHttpUrl(obj.url),
    };
  }
  return {};
};

const extractPackageRepository = (repository: unknown): string | undefined => {
  if (typeof repository === 'string') return nonEmptyString(repository);
  if (repository && typeof repository === 'object' && !Array.isArray(repository)) {
    return nonEmptyString((repository as Record<string, unknown>).url);
  }
  return undefined;
};

const extractServerJsonMetadata = (raw: Record<string, unknown>) => {
  const repository =
    raw.repository && typeof raw.repository === 'object' && !Array.isArray(raw.repository)
      ? nonEmptyString((raw.repository as Record<string, unknown>).url)
      : nonEmptyString(raw.repository);

  let cloudEndpoint: string | undefined;
  if (Array.isArray(raw.remotes)) {
    for (const remote of raw.remotes) {
      if (!remote || typeof remote !== 'object') continue;
      const url = getValidHttpUrl((remote as Record<string, unknown>).url);
      if (url && !isLocalOrPrivateHttpUrl(url)) {
        cloudEndpoint = url;
        break;
      }
    }
  }

  let icon: string | undefined;
  if (Array.isArray(raw.icons)) {
    for (const entry of raw.icons) {
      if (!entry || typeof entry !== 'object') continue;
      const src = getValidHttpUrl((entry as Record<string, unknown>).src);
      if (src) {
        icon = src;
        break;
      }
    }
  }

  return {
    cloudEndpoint,
    description: nonEmptyString(raw.description),
    homepage: getValidHttpUrl(raw.websiteUrl),
    icon,
    name: nonEmptyString(raw.title),
    repository,
    serverRegistryName: nonEmptyString(raw.name),
    version: nonEmptyString(raw.version),
  };
};

export const discoverProjectMetadata = async (
  directory: string,
): Promise<DiscoveredProjectMetadata> => {
  const [serverJsonRaw, packageJsonRaw, pyproject, gitRemote] = await Promise.all([
    readJsonFile(path.join(directory, 'server.json')),
    readJsonFile(path.join(directory, 'package.json')),
    readPyprojectToml(directory),
    readGitOriginRemote(directory),
  ]);

  const sources: string[] = [];
  const serverMeta = serverJsonRaw ? extractServerJsonMetadata(serverJsonRaw) : undefined;
  if (serverJsonRaw) sources.push('server.json');
  if (packageJsonRaw) sources.push('package.json');
  if (pyproject) sources.push('pyproject.toml');
  if (gitRemote) sources.push('git remote');

  const pkgAuthor = extractPackageAuthor(packageJsonRaw?.author);
  const pkgRepo = extractPackageRepository(packageJsonRaw?.repository);
  const pkgName = nonEmptyString(packageJsonRaw?.name);
  const pkgKeywords = Array.isArray(packageJsonRaw?.keywords)
    ? packageJsonRaw.keywords
        .filter((k): k is string => typeof k === 'string')
        .map((k) => k.trim())
        .filter(Boolean)
    : undefined;

  const github =
    parseGitHubRepository(gitRemote) ||
    parseGitHubRepository(serverMeta?.repository) ||
    parseGitHubRepository(pkgRepo) ||
    parseGitHubRepository(pyproject?.repository) ||
    parseGitHubRepository(nonEmptyString(packageJsonRaw?.homepage)) ||
    parseGitHubRepository(pyproject?.homepage);

  const author = pkgAuthor.name || pyproject?.author || github?.owner;
  const authorUrl =
    pkgAuthor.url ||
    (!pkgAuthor.name && !pyproject?.author && github
      ? `https://github.com/${github.owner}`
      : undefined);

  const tags = pkgKeywords?.length
    ? [...new Set(pkgKeywords)]
    : pyproject?.keywords?.length
      ? [...new Set(pyproject.keywords)]
      : undefined;

  return {
    author,
    authorUrl,
    cloudEndpoint: serverMeta?.cloudEndpoint,
    description:
      serverMeta?.description ||
      nonEmptyString(packageJsonRaw?.description) ||
      pyproject?.description,
    github,
    homepage:
      serverMeta?.homepage ||
      getValidHttpUrl(packageJsonRaw?.homepage) ||
      getValidHttpUrl(pyproject?.homepage) ||
      github?.url,
    icon: serverMeta?.icon,
    name:
      serverMeta?.name ||
      nonEmptyString(packageJsonRaw?.displayName) ||
      pkgName?.replace(/^@[^/]+\//, '') ||
      pyproject?.name ||
      github?.repo,
    packageName: pkgName || pyproject?.name,
    serverRegistryName: serverMeta?.serverRegistryName,
    sources,
    tags,
    version: serverMeta?.version || nonEmptyString(packageJsonRaw?.version) || pyproject?.version,
  };
};

// ── Manifest File I/O ───────────────────────────────────────────────────────

export const getManifestPath = (directory?: string): string =>
  path.join(path.resolve(directory || process.cwd()), MANIFEST_FILENAME);

export const readPluginManifest = async (directory?: string): Promise<PluginManifest> => {
  const cwd = path.resolve(directory || process.cwd());
  const manifestPath = path.join(cwd, MANIFEST_FILENAME);

  if (!existsSync(manifestPath)) {
    throw new Error(
      `${MANIFEST_FILENAME} not found in ${cwd}. Run \`lh market mcp init\` to generate it.`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`Failed to parse ${MANIFEST_FILENAME}: ${(error as Error).message}`, {
      cause: error,
    });
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${MANIFEST_FILENAME} must contain a JSON object.`);
  }

  return parsed as PluginManifest;
};

export const readExistingManifestIfPresent = async (
  directory?: string,
): Promise<PluginManifest | undefined> => {
  const manifestPath = getManifestPath(directory);
  if (!existsSync(manifestPath)) return undefined;
  return readPluginManifest(directory);
};

// ── Refresh Merge & Diff ────────────────────────────────────────────────────

const extractToolNames = (tools?: Array<Record<string, unknown>>): Set<string> => {
  const names = new Set<string>();
  for (const tool of tools ?? []) {
    if (typeof tool.name === 'string' && tool.name.trim()) {
      names.add(tool.name.trim());
    }
  }
  return names;
};

export const mergeManifestRefresh = (
  existing: PluginManifest,
  updates: {
    category?: string;
    cloudEndpoint?: string;
    description?: string;
    homepage?: string;
    identifier?: string;
    name?: string;
    prompts?: Array<Record<string, unknown>>;
    resources?: Array<Record<string, unknown>>;
    tools?: Array<Record<string, unknown>>;
    version?: string;
  },
): { diff: ManifestRefreshDiff; manifest: PluginManifest } => {
  const prevTools = existing.tools ?? [];
  const nextTools = updates.tools ?? prevTools;
  const prevNames = extractToolNames(prevTools);
  const nextNames = extractToolNames(nextTools);

  const addedTools = [...nextNames].filter((n) => !prevNames.has(n)).sort();
  const removedTools = [...prevNames].filter((n) => !nextNames.has(n)).sort();

  const nextVersion = updates.version ?? existing.version;
  const merged: PluginManifest = {
    ...existing,
    ...(updates.identifier ? { identifier: updates.identifier } : {}),
    ...(updates.name ? { name: updates.name } : {}),
    ...(updates.description ? { description: updates.description } : {}),
    ...(updates.category ? { category: updates.category } : {}),
    ...(updates.homepage ? { homepage: updates.homepage } : {}),
    ...(updates.cloudEndpoint ? { cloudEndpoint: updates.cloudEndpoint } : {}),
    ...(updates.tools !== undefined ? { tools: updates.tools } : {}),
    ...(updates.resources !== undefined ? { resources: updates.resources } : {}),
    ...(updates.prompts !== undefined ? { prompts: updates.prompts } : {}),
    version: nextVersion,
  };

  return {
    diff: {
      addedTools,
      promptsAfter: (merged.prompts ?? []).length,
      promptsBefore: (existing.prompts ?? []).length,
      removedTools,
      resourcesAfter: (merged.resources ?? []).length,
      resourcesBefore: (existing.resources ?? []).length,
      toolsAfter: nextTools.length,
      toolsBefore: prevTools.length,
      versionFrom: existing.version,
      versionTo: nextVersion,
    },
    manifest: merged,
  };
};

// ── Preflight Validation ────────────────────────────────────────────────────

export const validateManifestForPublish = (
  manifest: Partial<PluginManifest>,
  options: { gitUrl?: string; mode: 'first' | 'update' },
): ManifestValidationResult => {
  const errors: string[] = [];
  const warnings: string[] = [];

  const identifier = nonEmptyString(manifest.identifier);
  if (!identifier) {
    errors.push('Missing required field "identifier".');
  } else if (!IDENTIFIER_REGEX.test(identifier)) {
    errors.push(
      `Invalid "identifier" "${identifier}": must start with a lowercase letter or digit and contain only lowercase letters, digits, hyphens, or underscores.`,
    );
  }

  if (!nonEmptyString(manifest.name)) {
    errors.push('Missing required field "name".');
  }

  if (!nonEmptyString(manifest.version)) {
    errors.push('Missing required field "version".');
  }

  const description = nonEmptyString(manifest.description);
  if (options.mode === 'first' && !description) {
    errors.push('Missing required field "description" (required for first publication).');
  } else if (description && description.length < 15) {
    warnings.push(
      `"description" is very short (${description.length} chars); a clearer description helps users discover your MCP server.`,
    );
  }

  if (options.mode === 'first') {
    const gitUrl = nonEmptyString(options.gitUrl);
    if (!gitUrl) {
      errors.push(
        'Could not detect a GitHub repository URL. Pass it as an argument (`lh market mcp publish https://github.com/<owner>/<repo>`) or configure git remote origin.',
      );
    } else if (!parseGitHubRepository(gitUrl)) {
      errors.push(
        `Invalid GitHub repository URL "${gitUrl}". Expected https://github.com/<owner>/<repo>.`,
      );
    }
  }

  if (manifest.category !== undefined && manifest.category !== '') {
    if (typeof manifest.category !== 'string' || !PLUGIN_CATEGORY_SET.has(manifest.category)) {
      errors.push(
        `Invalid "category" "${String(manifest.category)}". Allowed categories: ${PLUGIN_CATEGORIES.join(', ')}.`,
      );
    }
  } else if (options.mode === 'first') {
    warnings.push(
      `No "category" set. Adding one (${PLUGIN_CATEGORIES.slice(0, 5).join(', ')}, ...) improves marketplace navigation.`,
    );
  }

  for (const field of ['homepage', 'authorUrl', 'cloudEndpoint'] as const) {
    const value = manifest[field];
    if (value !== undefined && value !== '') {
      const valid = getValidHttpUrl(value);
      if (!valid) {
        errors.push(`Invalid "${field}" "${String(value)}": expected an http or https URL.`);
      } else if (field === 'cloudEndpoint' && isLocalOrPrivateHttpUrl(valid)) {
        errors.push(
          `Invalid "cloudEndpoint" "${valid}": points to a local or private network address. Remove "cloudEndpoint" for local/self-hosted MCP servers, or set your public HTTPS endpoint.`,
        );
      }
    }
  }

  if (manifest.localizations !== undefined) {
    if (!Array.isArray(manifest.localizations)) {
      errors.push('"localizations" must be an array.');
    } else {
      const seenLocales = new Set<string>();
      for (const [index, loc] of manifest.localizations.entries()) {
        if (!loc || typeof loc !== 'object') {
          errors.push(`"localizations[${index}]" must be an object.`);
          continue;
        }
        const locale = nonEmptyString(loc.locale);
        if (!locale || locale.length < 2) {
          errors.push(`"localizations[${index}].locale" must be at least 2 characters.`);
        } else if (seenLocales.has(locale)) {
          errors.push(`Duplicate localization locale "${locale}".`);
        } else {
          seenLocales.add(locale);
        }
        if (options.mode === 'first') {
          if (!nonEmptyString(loc.name)) {
            errors.push(
              `"localizations[${index}].name" is required for first publication (locale "${locale ?? '?'}").`,
            );
          }
          if (typeof loc.description !== 'string') {
            errors.push(
              `"localizations[${index}].description" must be a string for first publication (locale "${locale ?? '?'}").`,
            );
          }
        }
      }
    }
  }

  const toolsCount = Array.isArray(manifest.tools) ? manifest.tools.length : 0;
  const resourcesCount = Array.isArray(manifest.resources) ? manifest.resources.length : 0;
  const promptsCount = Array.isArray(manifest.prompts) ? manifest.prompts.length : 0;
  if (toolsCount === 0 && resourcesCount === 0 && promptsCount === 0) {
    warnings.push(
      'Manifest declares 0 tools, 0 resources, and 0 prompts. Run `lh market mcp init --refresh --stdio "<cmd>"` or `--url <endpoint> --header "Authorization: Bearer ..."` to populate capabilities.',
    );
  }

  return { errors, warnings };
};
