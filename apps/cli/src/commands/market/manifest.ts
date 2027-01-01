import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  hasUrlCredentials,
  isLocalOrPrivateHttpUrl,
  PLUGIN_CATEGORIES,
  type pluginArtifactsInputSchema,
  type pluginDeploymentOptionInputSchema,
  publicMcpEndpointSchema,
  publishPluginInputSchema,
  publishPluginVersionInputSchema,
} from '@lobechat/types/discover/mcpPublish';
import type { z } from 'zod';

const execFileAsync = promisify(execFile);

export const MANIFEST_FILENAME = 'lhm.plugin.json';

export { isLocalOrPrivateHttpUrl, PLUGIN_CATEGORIES };
export type PluginCategory = (typeof PLUGIN_CATEGORIES)[number];

export interface PluginLocalization {
  description?: string;
  locale: string;
  name?: string;
  summary?: string;
  tags?: string[];
}

export interface PluginManifest {
  artifacts?: z.input<typeof pluginArtifactsInputSchema>;
  author?: string;
  authorUrl?: string;
  category?: string;
  cloudEndpoint?: string | null;
  deploymentOptions?: Array<z.input<typeof pluginDeploymentOptionInputSchema>> | null;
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
  payload?:
    | { mode: 'first'; input: z.output<typeof publishPluginInputSchema> }
    | { mode: 'update'; input: z.output<typeof publishPluginVersionInputSchema> };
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

export const getPublicMetadataUrl = (value: unknown) => {
  const url = getValidHttpUrl(value);
  return url && !hasUrlCredentials(url) ? url : undefined;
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

    const kvMatch = line.match(/^(["']?)([\w-]+)\1\s*=\s*(.+)$/);
    if (!kvMatch) continue;
    const key = kvMatch[2].toLowerCase();
    let valueText = kvMatch[3].trim();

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
      url: getPublicMetadataUrl(obj.url),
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
      const url = getPublicMetadataUrl((remote as Record<string, unknown>).url);
      if (url && publicMcpEndpointSchema.safeParse(url).success) {
        cloudEndpoint = url;
        break;
      }
    }
  }

  let icon: string | undefined;
  if (Array.isArray(raw.icons)) {
    for (const entry of raw.icons) {
      if (!entry || typeof entry !== 'object') continue;
      const src = getPublicMetadataUrl((entry as Record<string, unknown>).src);
      if (src) {
        icon = src;
        break;
      }
    }
  }

  return {
    cloudEndpoint,
    description: nonEmptyString(raw.description),
    homepage: getPublicMetadataUrl(raw.websiteUrl),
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
      getPublicMetadataUrl(packageJsonRaw?.homepage) ||
      getPublicMetadataUrl(pyproject?.homepage) ||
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

  const { identifier, ...data } = manifest;
  const parsed =
    options.mode === 'first'
      ? publishPluginInputSchema.safeParse({ ...manifest, gitUrl: options.gitUrl })
      : publishPluginVersionInputSchema.safeParse({ data, identifier });

  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path.join('.');
      if (field === 'gitUrl') {
        errors.push(
          'Invalid GitHub repository URL. Pass https://github.com/<owner>/<repo> or configure git remote origin.',
        );
      } else if (field === 'description' && !nonEmptyString(manifest.description)) {
        errors.push('Missing required field "description" (required for first publication).');
      } else {
        errors.push(`Invalid "${field}": ${issue.message}`);
      }
    }
  }

  const description = nonEmptyString(manifest.description);
  if (description && description.length < 15) {
    warnings.push(
      `"description" is very short (${description.length} chars); a clearer description helps users discover your MCP server.`,
    );
  }
  if (options.mode === 'first' && !manifest.category) {
    warnings.push(
      `No "category" set. Adding one (${PLUGIN_CATEGORIES.slice(0, 5).join(', ')}, ...) improves marketplace navigation.`,
    );
  }

  const toolsCount = Array.isArray(manifest.tools) ? manifest.tools.length : 0;
  const resourcesCount = Array.isArray(manifest.resources) ? manifest.resources.length : 0;
  const promptsCount = Array.isArray(manifest.prompts) ? manifest.prompts.length : 0;
  if (toolsCount === 0 && resourcesCount === 0 && promptsCount === 0) {
    warnings.push(
      'Manifest declares 0 tools, 0 resources, and 0 prompts. Run `lh market mcp init --refresh --stdio "<cmd>"` or `--url <endpoint> --header "Authorization: Bearer ..."` to populate capabilities.',
    );
  }

  if (Array.isArray(manifest.deploymentOptions)) {
    const nonWebTransports = [
      ...new Set(
        manifest.deploymentOptions
          .map((opt) => opt?.connection?.type)
          .filter((type): type is 'sse' | 'websocket' => type === 'sse' || type === 'websocket'),
      ),
    ];
    if (nonWebTransports.length > 0) {
      warnings.push(
        `deploymentOptions declares ${nonWebTransports.join('/')} transport(s). They are saved for catalog display and external MCP clients; current LobeHub Web one-click install supports "http" (Streamable HTTP), hosted "cloud", and desktop/device "stdio".`,
      );
    }
  }

  if (!parsed.success) return { errors, warnings };
  const payload: ManifestValidationResult['payload'] =
    'data' in parsed.data
      ? { mode: 'update', input: parsed.data }
      : { mode: 'first', input: parsed.data };
  return { errors, payload, warnings };
};
