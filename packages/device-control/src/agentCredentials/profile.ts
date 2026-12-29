import { randomUUID } from 'node:crypto';
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/**
 * Seed the managed profile a credential run uses (`CLAUDE_CONFIG_DIR` /
 * `CODEX_HOME`) from the user's own, non-secret config, so the run keeps the
 * user's instructions, skills, plugins and MCP servers while authenticating
 * only with the installed credential.
 *
 * Runs before every spawn, so edits to the user's config reach the next run.
 * Each piece is best-effort except the Codex credential-store pin, which the
 * installed login depends on.
 */

const FILE_MODE = 0o600;

type Env = Record<string, string | undefined>;

export interface SeedProfileOptions {
  /** Env the spawned agent inherits; decides where the user's own config is. */
  env: Env;
  /** Home directory override for tests. */
  homeDir?: string;
  /**
   * Skip linking host-local content entries (instructions, skills, commands,
   * agents, plugins, prompts) and host-local MCP server configs, and remove
   * any previously linked copies from the reused managed profile directory.
   *
   * Used for cross-device Brain-Hand (`device-exec`) runs so the Brain keeps
   * its sanitized settings, credential store pin, and relay config without
   * leaking host-local skills, instructions, or MCP servers into the run.
   */
  isolateHostContent?: boolean;
}

/** Env keys in Claude Code `settings.json` that would choose another login. */
const CLAUDE_SETTINGS_AUTH_ENV = new Set([
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CONFIG_DIR',
]);

/** `settings.json` keys that run a helper to mint other credentials. */
const CLAUDE_SETTINGS_AUTH_KEYS = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport'];

/** Linked so the run sees the user's live copies. */
const CLAUDE_LINKED_ENTRIES = ['CLAUDE.md', 'agents', 'commands', 'plugins', 'skills'];
const CODEX_LINKED_ENTRIES = ['AGENTS.md', 'prompts', 'skills'];
/** Non-secret Antigravity customization entries under `~/.gemini` and `~/.gemini/antigravity-cli`. */
const ANTIGRAVITY_GEMINI_LINKED_ENTRIES = ['GEMINI.md', 'config'];
const ANTIGRAVITY_APP_LINKED_ENTRIES = ['conversations'];

/** Settings keys in `antigravity-cli/settings.json` that pick a provider or login. */
const ANTIGRAVITY_SETTINGS_AUTH_KEYS = [
  'apiKey',
  'auth',
  'authType',
  'cloudCodeEndpoint',
  'geminiApiKey',
  'googleApiKey',
  'googleGeminiBaseUrl',
  'modelProvider',
  'oauth',
];

/**
 * Top-level Codex config keys that pick a login method, a credential store,
 * or a provider (directly, or through a profile) that could authenticate and
 * bill somewhere other than the installed `auth.json`.
 */
const CODEX_AUTH_CONFIG_KEYS = [
  'cli_auth_credentials_store',
  'forced_chatgpt_workspace_id',
  'forced_login_method',
  'model_provider',
  'preferred_auth_method',
  'profile',
];

/** One TOML key segment: bare, "basic" or 'literal'. */
const TOML_KEY_SEGMENT = String.raw`(?:[\w-]+|"(?:[^"\\]|\\.)*"|'[^']*')`;
const TOML_DOTTED_KEY = String.raw`${TOML_KEY_SEGMENT}(?:\s*\.\s*${TOML_KEY_SEGMENT})*`;
/** A TOML table header: `[a.b]` or `[[a.b]]`. */
const TOML_TABLE_HEADER = new RegExp(
  String.raw`^\s*\[\[?\s*(${TOML_DOTTED_KEY})\s*\]\]?\s*(?:#.*)?$`,
);
/** A key/value line: `a.b = ...`. */
const TOML_KEY_VALUE = new RegExp(String.raw`^\s*(${TOML_DOTTED_KEY})\s*=`);

/**
 * `"model_provider"`, `'profiles'.work` and `model_provider` are the same
 * TOML keys: drop the quotes so the filters compare bare dotted paths.
 */
const normalizeTomlKey = (dottedKey: string) =>
  (dottedKey.match(new RegExp(TOML_KEY_SEGMENT, 'g')) ?? [])
    .map((segment) => {
      if (segment.startsWith('"')) {
        // TOML escapes are JSON's plus `\U`; an exotic one just keeps its raw text.
        try {
          return JSON.parse(segment) as string;
        } catch {
          return segment.slice(1, -1);
        }
      }
      if (segment.startsWith("'")) return segment.slice(1, -1);
      return segment;
    })
    .join('.');

/** Custom provider definitions; the managed run only uses the built-in one. */
const isCodexProviderPath = (dottedPath: string) =>
  dottedPath === 'model_providers' || dottedPath.startsWith('model_providers.');

/** Host-local MCP servers configured in Codex `config.toml`. */
const isCodexMcpServerPath = (dottedPath: string) =>
  dottedPath === 'mcp_servers' || dottedPath.startsWith('mcp_servers.');

/** Profiles stay, minus the provider they would switch to. */
const isCodexProfileProviderKey = (dottedPath: string) =>
  /^profiles\.[^.]+\.model_provider$/.test(dottedPath);

/**
 * Names of the instruction files copied (not linked) on Windows, with the
 * copy's mtime, so a later seed refreshes an untouched copy but never one the
 * agent edited.
 */
const COPIED_ENTRIES_FILE = '.lobehub-copied-entries.json';

const CODEX_CREDENTIAL_STORE_PIN = 'cli_auth_credentials_store = "file"';

const lstatOrUndefined = (target: string) => lstat(target).catch(() => undefined);

const writePrivate = async (file: string, content: string) => {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, content, { encoding: 'utf8', mode: FILE_MODE });
    await chmod(temp, FILE_MODE);
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
};

const readJsonObject = async (file: string): Promise<Record<string, unknown> | undefined> => {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

const bestEffort = async (work: () => Promise<unknown>) => {
  try {
    await work();
  } catch {
    // A missing or unreadable piece of user config must not block the run.
  }
};

type CopiedEntries = Record<string, number>;

const readCopiedEntries = async (managedDir: string): Promise<CopiedEntries> => {
  const stored = await readJsonObject(path.join(managedDir, COPIED_ENTRIES_FILE));
  const entries: CopiedEntries = {};
  for (const [name, mtime] of Object.entries(stored ?? {})) {
    if (typeof mtime === 'number') entries[name] = mtime;
  }
  return entries;
};

/**
 * Remove a managed symlink (or untouched Windows file copy) at
 * `managedDir/name`. Returns `false` if the target is a real file or directory
 * created/edited by the agent so callers leave it untouched.
 */
const removeManagedEntry = async (
  managedDir: string,
  name: string,
  copied: CopiedEntries,
): Promise<boolean> => {
  const target = path.join(managedDir, name);
  const targetStat = await lstatOrUndefined(target);
  const ownCopy = !!targetStat?.isFile() && copied[name] === targetStat.mtimeMs;
  if (targetStat && !targetStat.isSymbolicLink() && !ownCopy) {
    delete copied[name];
    return false;
  }
  if (targetStat) await rm(target, { force: true });
  delete copied[name];
  return true;
};

/**
 * Point `managedDir/name` at `sourceDir/name`. A link (or Windows copy) this
 * module made is refreshed; a real file or directory the agent created or
 * edited in the profile is left alone; an entry whose source disappeared is
 * removed. `copied` tracks the Windows copies and is updated in place.
 */
const linkEntry = async (
  sourceDir: string,
  managedDir: string,
  name: string,
  copied: CopiedEntries,
) => {
  const source = path.join(sourceDir, name);
  const target = path.join(managedDir, name);
  const [sourceStat, removable] = await Promise.all([
    lstatOrUndefined(source),
    removeManagedEntry(managedDir, name, copied),
  ]);
  if (!removable || !sourceStat) return;

  if (process.platform === 'win32') {
    // File symlinks need a privilege on Windows: junction dirs, copy files.
    if (sourceStat.isDirectory()) {
      await symlink(source, target, 'junction');
    } else {
      await copyFile(source, target);
      copied[name] = (await lstat(target)).mtimeMs;
    }
    return;
  }
  await symlink(source, target);
};

const mutateManagedEntries = async (
  managedDir: string,
  names: string[],
  step: (name: string, copied: CopiedEntries) => Promise<void>,
) => {
  const copied = await readCopiedEntries(managedDir);
  const before = JSON.stringify(copied);
  for (const name of names) {
    await bestEffort(() => step(name, copied));
  }
  if (JSON.stringify(copied) === before) return;
  await bestEffort(() =>
    writePrivate(path.join(managedDir, COPIED_ENTRIES_FILE), JSON.stringify(copied)),
  );
};

const linkEntries = (sourceDir: string, managedDir: string, names: string[]) =>
  mutateManagedEntries(managedDir, names, (name, copied) =>
    linkEntry(sourceDir, managedDir, name, copied),
  );

const unlinkEntries = (managedDir: string, names: string[]) =>
  mutateManagedEntries(managedDir, names, async (name, copied) => {
    await removeManagedEntry(managedDir, name, copied);
  });

const isSameDir = (a: string, b: string) => path.resolve(a) === path.resolve(b);

/** The user's own Claude Code config dir and `.claude.json`. */
const userClaudePaths = (
  managedDir: string,
  { env, homeDir = os.homedir() }: SeedProfileOptions,
) => {
  const configured = env.CLAUDE_CONFIG_DIR?.trim();
  if (configured && !isSameDir(configured, managedDir)) {
    return { configDir: configured, stateFile: path.join(configured, '.claude.json') };
  }
  return {
    configDir: path.join(homeDir, '.claude'),
    stateFile: path.join(homeDir, '.claude.json'),
  };
};

export const seedClaudeProfile = async (managedDir: string, options: SeedProfileOptions) => {
  const user = userClaudePaths(managedDir, options);

  await bestEffort(async () => {
    const settings = await readJsonObject(path.join(user.configDir, 'settings.json'));
    const target = path.join(managedDir, 'settings.json');
    if (!settings) {
      await rm(target, { force: true });
      return;
    }
    for (const key of CLAUDE_SETTINGS_AUTH_KEYS) delete settings[key];
    if (settings.env && typeof settings.env === 'object') {
      const env = { ...(settings.env as Record<string, unknown>) };
      for (const key of Object.keys(env)) if (CLAUDE_SETTINGS_AUTH_ENV.has(key)) delete env[key];
      settings.env = env;
    }
    await writePrivate(target, JSON.stringify(settings, null, 2));
  });

  if (options.isolateHostContent) {
    await unlinkEntries(managedDir, CLAUDE_LINKED_ENTRIES);
  } else {
    await linkEntries(user.configDir, managedDir, CLAUDE_LINKED_ENTRIES);
  }

  // User-scope MCP servers live in `.claude.json` beside session state and
  // the account record; copy only `mcpServers` into the profile's own file,
  // or strip them when host content is isolated (they execute on the Brain
  // host rather than the Hand device).
  await bestEffort(async () => {
    const target = path.join(managedDir, '.claude.json');
    const managedState = (await readJsonObject(target)) ?? {};
    const next = { ...managedState };
    if (options.isolateHostContent) {
      delete next.mcpServers;
    } else {
      const userState = await readJsonObject(user.stateFile);
      const servers = userState?.mcpServers;
      if (servers && typeof servers === 'object') next.mcpServers = servers;
      else delete next.mcpServers;
    }
    if (JSON.stringify(next) === JSON.stringify(managedState)) return;
    await writePrivate(target, JSON.stringify(next, null, 2));
  });
};

export interface BuildManagedCodexConfigOptions {
  /** Drop host-local `[mcp_servers.*]` tables and keys (for cross-device Brain-Hand). */
  stripMcpServers?: boolean;
}

/**
 * Drop top-level auth / credential-store / provider keys, custom provider
 * tables and profile provider overrides, then pin the file store.
 */
export const buildManagedCodexConfig = (
  userConfig: string | undefined,
  options: BuildManagedCodexConfigOptions = {},
) => {
  const { stripMcpServers = false } = options;
  const kept: string[] = [];
  let table: string | undefined;
  for (const line of (userConfig ?? '').split(/\r?\n/)) {
    const rawHeader = TOML_TABLE_HEADER.exec(line)?.[1];
    if (rawHeader !== undefined) table = normalizeTomlKey(rawHeader);
    if (
      table !== undefined &&
      (isCodexProviderPath(table) || (stripMcpServers && isCodexMcpServerPath(table)))
    ) {
      continue;
    }
    const rawKey = rawHeader === undefined ? TOML_KEY_VALUE.exec(line)?.[1] : undefined;
    if (rawKey !== undefined) {
      const key = normalizeTomlKey(rawKey);
      // Resolve against the table, so `[profiles]` + `work.model_provider` matches too.
      const fullKey = table === undefined ? key : `${table}.${key}`;
      if (
        (table === undefined && CODEX_AUTH_CONFIG_KEYS.includes(key)) ||
        isCodexProviderPath(fullKey) ||
        isCodexProfileProviderKey(fullKey) ||
        (stripMcpServers && isCodexMcpServerPath(fullKey))
      ) {
        continue;
      }
    }
    kept.push(line);
  }
  // Top-level keys must precede the first table, so the pin goes first.
  return `${CODEX_CREDENTIAL_STORE_PIN}\n${kept.join('\n').replace(/^\n+/, '')}`.trimEnd() + '\n';
};

/** The provider id a Codex relay run is pointed at in its managed config. */
export const CODEX_RELAY_PROVIDER_ID = 'lobehub_relay';

// Codex offers its built-in image tool on a custom provider only when the provider carries a
// non-empty `x-openai-actor-authorization` header (openai/codex#29513). The value is a marker,
// not a credential: the relay authenticates with `env_key` and drops this header before upstream.
const CODEX_RELAY_ACTOR_HEADER = 'x-openai-actor-authorization';
const CODEX_RELAY_ACTOR_MARKER = 'lobehub-relay';

/** A model relay a Codex run uses instead of a login (see `AgentRunOpenAIRelaySecret`). */
export interface CodexRelayProvider {
  /** Relay API root, already validated (HTTPS, or HTTP to loopback; no credentials or query). */
  baseUrl: string;
  /** Env variable the run token is passed in; the config names it, never holds it. */
  envKey: string;
}

/**
 * The managed config of a relay run: the user's settings without their auth and provider keys
 * (`buildManagedCodexConfig`), with the relay selected as the run's only provider.
 */
export const buildCodexRelayConfig = (
  userConfig: string | undefined,
  relay: CodexRelayProvider,
  options: BuildManagedCodexConfigOptions = {},
) =>
  [
    // Top-level keys must precede the first table.
    `model_provider = "${CODEX_RELAY_PROVIDER_ID}"`,
    buildManagedCodexConfig(userConfig, options).trimEnd(),
    '',
    `[model_providers.${CODEX_RELAY_PROVIDER_ID}]`,
    'name = "LobeHub"',
    `base_url = ${JSON.stringify(relay.baseUrl)}`,
    `env_key = ${JSON.stringify(relay.envKey)}`,
    'wire_api = "responses"',
    `http_headers = { ${JSON.stringify(CODEX_RELAY_ACTOR_HEADER)} = ${JSON.stringify(CODEX_RELAY_ACTOR_MARKER)} }`,
    '',
  ].join('\n');

export const seedCodexProfile = async (
  managedHome: string,
  { env, homeDir = os.homedir(), isolateHostContent }: SeedProfileOptions,
  /** Point the profile at a model relay instead of the `auth.json` login. */
  relay?: CodexRelayProvider,
) => {
  const configured = env.CODEX_HOME?.trim();
  const userHome =
    configured && !isSameDir(configured, managedHome) ? configured : path.join(homeDir, '.codex');

  const userConfig = await readFile(path.join(userHome, 'config.toml'), 'utf8').catch(
    () => undefined,
  );
  const configOptions: BuildManagedCodexConfigOptions = {
    stripMcpServers: isolateHostContent,
  };
  // Not best-effort: without the pin a keyring default could hide auth.json.
  await writePrivate(
    path.join(managedHome, 'config.toml'),
    relay
      ? buildCodexRelayConfig(userConfig, relay, configOptions)
      : buildManagedCodexConfig(userConfig, configOptions),
  );

  if (isolateHostContent) {
    await unlinkEntries(managedHome, CODEX_LINKED_ENTRIES);
  } else {
    await linkEntries(userHome, managedHome, CODEX_LINKED_ENTRIES);
  }
};

/**
 * Isolated `antigravity-cli/settings.json` for a Gemini relay run: keeps the
 * user's non-auth settings while pinning `modelProvider: "gemini"` so `agy`
 * routes through `GOOGLE_GEMINI_BASE_URL` / `GEMINI_API_KEY` instead of OAuth.
 */
export const buildAntigravityRelaySettings = (
  userSettings: Record<string, unknown> | undefined,
): Record<string, unknown> => {
  const next: Record<string, unknown> = userSettings ? { ...userSettings } : {};
  for (const key of ANTIGRAVITY_SETTINGS_AUTH_KEYS) delete next[key];
  next.modelProvider = 'gemini';
  return next;
};

/**
 * Settings for an Antigravity run on a placeholder Google login behind the
 * local Cloud Code proxy: the user's non-auth settings, with nothing that
 * picks another provider, key or endpoint.
 */
export const buildAntigravityLoopbackSettings = (
  userSettings: Record<string, unknown> | undefined,
): Record<string, unknown> => {
  const next: Record<string, unknown> = userSettings ? { ...userSettings } : {};
  for (const key of ANTIGRAVITY_SETTINGS_AUTH_KEYS) delete next[key];
  delete next.modelProvider;
  return next;
};

/**
 * Seed the isolated `--gemini-dir` an Antigravity relay run uses from the
 * user's `~/.gemini`. Links non-secret customizations (`config`, `GEMINI.md`,
 * `antigravity-cli/conversations`) while never copying or linking OAuth tokens
 * (`antigravity-oauth-token*`, `oauth_creds.json`) and never modifying the
 * user's real `~/.gemini/antigravity-cli/settings.json`.
 */
export const seedAntigravityProfile = async (
  managedGeminiDir: string,
  { homeDir = os.homedir(), isolateHostContent }: SeedProfileOptions,
  {
    login = 'gemini-relay',
  }: {
    /**
     * `gemini-relay` pins `modelProvider: "gemini"`; `cloud-code-loopback` keeps the Google login
     * (no provider pin) for a run whose placeholder login reaches Cloud Code via the local proxy.
     */
    login?: 'cloud-code-loopback' | 'gemini-relay';
  } = {},
) => {
  const userGeminiDir = path.join(homeDir, '.gemini');
  if (isSameDir(userGeminiDir, managedGeminiDir)) {
    throw new Error('Refusing to seed Antigravity relay profile into the user Gemini directory');
  }

  const userAppDir = path.join(userGeminiDir, 'antigravity-cli');
  const managedAppDir = path.join(managedGeminiDir, 'antigravity-cli');
  await mkdir(managedAppDir, { mode: 0o700, recursive: true });
  await chmod(managedAppDir, 0o700);

  const userSettings = await readJsonObject(path.join(userAppDir, 'settings.json'));
  // Not best-effort: without `modelProvider: "gemini"`, agy falls back to OAuth.
  await writePrivate(
    path.join(managedAppDir, 'settings.json'),
    `${JSON.stringify(
      login === 'gemini-relay'
        ? buildAntigravityRelaySettings(userSettings)
        : buildAntigravityLoopbackSettings(userSettings),
      null,
      2,
    )}\n`,
  );

  if (isolateHostContent) {
    await unlinkEntries(managedGeminiDir, ANTIGRAVITY_GEMINI_LINKED_ENTRIES);
  } else {
    await linkEntries(userGeminiDir, managedGeminiDir, ANTIGRAVITY_GEMINI_LINKED_ENTRIES);
  }
  await linkEntries(userAppDir, managedAppDir, ANTIGRAVITY_APP_LINKED_ENTRIES);
};
