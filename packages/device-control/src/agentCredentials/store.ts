import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  DEVICE_AGENT_CREDENTIAL_PROVIDERS,
  type DeviceAgentCredentialProvider,
  type InstallAgentCredentialParams,
  type InstallAgentCredentialResult,
  type RemoveAgentCredentialParams,
  type RemoveAgentCredentialResult,
} from '@lobechat/types';

import {
  agentCredentialRunDir,
  beginAgentCredentialReplacement,
  stopAgentCredentialRuns,
  type StopAgentCredentialRunsOptions,
} from './runLease';

/** Owner-only access: the store holds bearer secrets. */
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

const CREDENTIAL_FILE = 'credential.json';
const STORE_VERSION = 1;
const ANTIGRAVITY_TOKEN_MAX_BYTES = 65_536;
const ANTIGRAVITY_TOKEN_FILE = 'antigravity-oauth-token';
const ANTIGRAVITY_STALE_TOKEN_FILES = [
  'antigravity-oauth-token-unified',
  'antigravity-oauth-token-unified-session',
] as const;

export interface AgentCredentialStoreOptions {
  /** Home directory override (used for Antigravity's `~/.gemini/antigravity-cli`); tests pin it. */
  homeDir?: string;
  /** Clock for expiry decisions; tests pin it. */
  now?: () => number;
  /**
   * Directory holding every installed credential, one subdirectory per
   * provider. Every client on a device must use the same one, because the
   * client that installs a credential may not be the one that runs the agent.
   */
  rootDir: string;
  /** Timing of stopping runs on a replaced login; tests shorten it. */
  runStop?: StopAgentCredentialRunsOptions;
}

/**
 * `~/.lobehub/agent-credentials`, shared by the desktop app and `lh connect`.
 * The desktop passes Electron's home path; the CLI uses the OS one.
 */
export const defaultAgentCredentialRootDir = (homeDir: string = os.homedir()) =>
  path.join(homeDir, '.lobehub', 'agent-credentials');

const antigravityConfigDirFor = (homeDir: string = os.homedir()) =>
  path.join(homeDir, '.gemini', 'antigravity-cli');

/**
 * Where one provider's credential and managed profile live. Only
 * `credential.json`, the Codex `home/auth.json`, and Antigravity's
 * `~/.gemini/antigravity-cli/antigravity-oauth-token` hold secrets; the
 * Claude/Codex profile dirs keep transcripts and memory, so removal leaves them.
 */
const agentCredentialPaths = (
  rootDir: string,
  provider: DeviceAgentCredentialProvider,
  homeDir?: string,
) => {
  const dir = path.join(rootDir, provider);
  const antigravityConfigDir = antigravityConfigDirFor(homeDir);
  return {
    /** `~/.gemini/antigravity-cli`, where `agy` reads/refreshes its OAuth token. */
    antigravityConfigDir,
    antigravityStaleTokenFiles: ANTIGRAVITY_STALE_TOKEN_FILES.map((name) =>
      path.join(antigravityConfigDir, name),
    ),
    antigravityTokenFile: path.join(antigravityConfigDir, ANTIGRAVITY_TOKEN_FILE),
    /** `CLAUDE_CONFIG_DIR` for runs on the installed Claude Code credential. */
    claudeConfigDir: path.join(dir, 'config'),
    /** `CODEX_HOME` holding the installed Codex `auth.json`. */
    codexHome: path.join(dir, 'home'),
    codexAuthFile: path.join(dir, 'home', 'auth.json'),
    dir,
    metadataFile: path.join(dir, CREDENTIAL_FILE),
    /** Leases of the runs using this credential (see `runLease.ts`). */
    runDir: agentCredentialRunDir(dir),
  };
};

/** Lease directory for runs on `provider`'s installed credential. */
export const agentCredentialRunDirFor = (
  rootDir: string,
  provider: DeviceAgentCredentialProvider,
) => agentCredentialPaths(rootDir, provider).runDir;

const isAgentCredentialProvider = (value: unknown): value is DeviceAgentCredentialProvider =>
  typeof value === 'string' &&
  (DEVICE_AGENT_CREDENTIAL_PROVIDERS as readonly string[]).includes(value);

const invalidParams = (detail: string) => new Error(`Invalid agent credential params: ${detail}`);

const parseProvider = (params: unknown): DeviceAgentCredentialProvider => {
  const provider = (params as { provider?: unknown } | null)?.provider;
  if (!isAgentCredentialProvider(provider)) {
    throw invalidParams(
      `provider must be one of ${DEVICE_AGENT_CREDENTIAL_PROVIDERS.map((p) => `"${p}"`).join(', ')}`,
    );
  }
  return provider;
};

/** A Codex `auth.json` must at least parse to an object. */
const parseCodexAuthJson = (authJson: string): Record<string, unknown> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(authJson);
  } catch {
    // Never echo the parser message: it can quote part of the secret.
    throw invalidParams('secret.authJson is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalidParams('secret.authJson must be a JSON object');
  }
  return parsed as Record<string, unknown>;
};

const decodeJwtPayload = (token: unknown): Record<string, unknown> | undefined => {
  if (typeof token !== 'string') return undefined;
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString());
    return payload && typeof payload === 'object' ? payload : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Who a Codex `auth.json` logs in as: the ChatGPT account plus the user in
 * it (one Team account holds many users), or the API key. `undefined` when
 * it cannot be told, which callers must treat as a different login.
 */
const codexLoginIdentity = (authJson: string | undefined): string | undefined => {
  if (authJson === undefined) return undefined;
  let auth: { OPENAI_API_KEY?: unknown; tokens?: Record<string, unknown> };
  try {
    auth = JSON.parse(authJson);
  } catch {
    return undefined;
  }
  const tokens = auth?.tokens;
  if (tokens && typeof tokens === 'object') {
    const accountId = typeof tokens.account_id === 'string' ? tokens.account_id : undefined;
    const user = decodeJwtPayload(tokens.id_token)?.sub;
    if (!accountId || typeof user !== 'string' || !user) return undefined;
    return `chatgpt:${accountId}:${user}`;
  }
  if (typeof auth?.OPENAI_API_KEY === 'string' && auth.OPENAI_API_KEY) {
    return `api-key:${createHash('sha256').update(auth.OPENAI_API_KEY).digest('hex')}`;
  }
  return undefined;
};

export interface ParsedAntigravityTokenFile {
  accessToken: string;
  authMethod?: string;
  expiry?: string;
  idTokenEmail?: string;
  refreshToken: string;
  tokenType?: string;
}

/**
 * Validate an Antigravity `antigravity-oauth-token` JSON payload. Never echoes
 * secret values or JSON.parse error messages.
 */
export const parseAntigravityTokenJson = (tokenJson: string): ParsedAntigravityTokenFile => {
  if (Buffer.byteLength(tokenJson, 'utf8') > ANTIGRAVITY_TOKEN_MAX_BYTES) {
    throw invalidParams(`secret.tokenJson exceeds ${ANTIGRAVITY_TOKEN_MAX_BYTES} bytes`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(tokenJson);
  } catch {
    // Never echo the parser message: it can quote part of the secret.
    throw invalidParams('secret.tokenJson is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalidParams('secret.tokenJson must be a JSON object');
  }
  const root = parsed as Record<string, unknown>;
  const token = root.token;
  if (!token || typeof token !== 'object' || Array.isArray(token)) {
    throw invalidParams('secret.tokenJson.token must be a JSON object');
  }
  const tokenObj = token as Record<string, unknown>;
  if (typeof tokenObj.access_token !== 'string' || !tokenObj.access_token.trim()) {
    throw invalidParams('secret.tokenJson.token.access_token must be a non-empty string');
  }
  if (typeof tokenObj.refresh_token !== 'string' || !tokenObj.refresh_token.trim()) {
    throw invalidParams('secret.tokenJson.token.refresh_token must be a non-empty string');
  }
  let expiry: string | undefined;
  if (tokenObj.expiry !== undefined) {
    if (typeof tokenObj.expiry !== 'string' || Number.isNaN(Date.parse(tokenObj.expiry))) {
      throw invalidParams('secret.tokenJson.token.expiry must be an ISO date');
    }
    expiry = new Date(tokenObj.expiry).toISOString();
  }
  const tokenType = tokenObj.token_type;
  if (tokenType !== undefined && typeof tokenType !== 'string') {
    throw invalidParams('secret.tokenJson.token.token_type must be a string');
  }
  const authMethod = root.auth_method;
  if (authMethod !== undefined && typeof authMethod !== 'string') {
    throw invalidParams('secret.tokenJson.auth_method must be a string');
  }
  const idTokenEmail = root.id_token_email;
  if (idTokenEmail !== undefined && typeof idTokenEmail !== 'string') {
    throw invalidParams('secret.tokenJson.id_token_email must be a string');
  }
  return {
    accessToken: tokenObj.access_token.trim(),
    ...(typeof authMethod === 'string' ? { authMethod } : {}),
    ...(expiry !== undefined ? { expiry } : {}),
    ...(typeof idTokenEmail === 'string' ? { idTokenEmail } : {}),
    refreshToken: tokenObj.refresh_token.trim(),
    ...(typeof tokenType === 'string' ? { tokenType } : {}),
  };
};

/**
 * Who an Antigravity token logs in as: lowercased `id_token_email` when
 * present, otherwise a SHA-256 hash of `refresh_token`. `undefined` when it
 * cannot be told, which callers treat as a different login.
 */
const antigravityLoginIdentity = (tokenJson: string | undefined): string | undefined => {
  if (tokenJson === undefined) return undefined;
  let parsed: { id_token_email?: unknown; token?: { refresh_token?: unknown } };
  try {
    parsed = JSON.parse(tokenJson);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
  if (typeof parsed.id_token_email === 'string' && parsed.id_token_email.trim()) {
    return `email:${parsed.id_token_email.trim().toLowerCase()}`;
  }
  const refreshToken = parsed.token?.refresh_token;
  if (typeof refreshToken === 'string' && refreshToken.trim()) {
    return `refresh:${createHash('sha256').update(refreshToken.trim()).digest('hex')}`;
  }
  return undefined;
};

/** Reported by a Codex run stopped because its login was replaced. */
export const CODEX_CREDENTIAL_REPLACED_REASON =
  'The Codex account on this device was replaced, so this run was stopped before it could keep using the previous account. Send the message again to continue on the new account.';

/** Reported by an Antigravity run stopped because its login was replaced. */
export const ANTIGRAVITY_CREDENTIAL_REPLACED_REASON =
  'The Antigravity account on this device was replaced, so this run was stopped before it could keep using the previous account. Send the message again to continue on the new account.';

/** Reported by an Antigravity run stopped because its installed login was removed. */
export const ANTIGRAVITY_CREDENTIAL_REMOVED_REASON =
  'The Antigravity account on this device was removed, so this run was stopped before it could keep using the previous account. Send the message again to continue.';

/**
 * Validate untrusted RPC params. Error messages name the bad field only, never
 * its value, because they travel back over the gateway.
 */
export const parseInstallAgentCredentialParams = (
  params: unknown,
): InstallAgentCredentialParams => {
  const provider = parseProvider(params);
  const secret = (params as { secret?: unknown }).secret as Record<string, unknown> | undefined;
  if (!secret || typeof secret !== 'object') throw invalidParams('secret is required');

  if (provider === 'claude-code') {
    if (secret.type !== 'claude-oauth-token') {
      throw invalidParams('provider "claude-code" takes a secret of type "claude-oauth-token"');
    }
    if (typeof secret.token !== 'string' || !secret.token.trim()) {
      throw invalidParams('secret.token must be a non-empty string');
    }
    if (typeof secret.expiresAt !== 'string' || Number.isNaN(Date.parse(secret.expiresAt))) {
      throw invalidParams('secret.expiresAt must be an ISO date');
    }
    return {
      provider,
      secret: {
        expiresAt: new Date(secret.expiresAt).toISOString(),
        token: secret.token.trim(),
        type: 'claude-oauth-token',
      },
    };
  }

  if (provider === 'codex') {
    if (secret.type !== 'codex-auth-json') {
      throw invalidParams('provider "codex" takes a secret of type "codex-auth-json"');
    }
    if (typeof secret.authJson !== 'string' || !secret.authJson.trim()) {
      throw invalidParams('secret.authJson must be a non-empty string');
    }
    parseCodexAuthJson(secret.authJson);
    return { provider, secret: { authJson: secret.authJson, type: 'codex-auth-json' } };
  }

  if (secret.type !== 'antigravity-oauth-token') {
    throw invalidParams('provider "antigravity" takes a secret of type "antigravity-oauth-token"');
  }
  if (typeof secret.tokenJson !== 'string' || !secret.tokenJson.trim()) {
    throw invalidParams('secret.tokenJson must be a non-empty string');
  }
  parseAntigravityTokenJson(secret.tokenJson);
  return { provider, secret: { tokenJson: secret.tokenJson, type: 'antigravity-oauth-token' } };
};

export const parseAgentCredentialProviderParams = (
  params: unknown,
): RemoveAgentCredentialParams => ({ provider: parseProvider(params) });

/** Create (or tighten) a directory so only the owner can enter it. */
const ensurePrivateDir = async (dir: string) => {
  await mkdir(dir, { mode: DIR_MODE, recursive: true });
  // `mkdir` honours the umask and leaves an existing directory alone.
  await chmod(dir, DIR_MODE);
};

/** Write through a private temp file and rename, so a reader never sees half a secret. */
const writePrivateFile = async (file: string, content: string) => {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, content, { encoding: 'utf8', flag: 'wx', mode: FILE_MODE });
    await chmod(temp, FILE_MODE);
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => {});
    throw error;
  }
};

const pathExists = (target: string) =>
  lstat(target).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    },
  );

const fileExists = (file: string) =>
  lstat(file).then(
    (stat) => stat.isFile(),
    () => false,
  );

interface StoredMetadata {
  expiresAt?: string;
  installedAt: string;
  /**
   * Codex only: which install wrote the current login, so an install that
   * finishes after a later one never restores its own login over it.
   */
  installId?: string;
  provider: DeviceAgentCredentialProvider;
  /** Claude Code only: the OAuth token. Codex keeps its secret in `auth.json`. */
  token?: string;
  version: number;
}

export const installAgentCredential = async (
  params: unknown,
  options: AgentCredentialStoreOptions,
): Promise<InstallAgentCredentialResult> => {
  const { provider, secret } = parseInstallAgentCredentialParams(params);
  const paths = agentCredentialPaths(options.rootDir, provider, options.homeDir);
  const installedAt = new Date(options.now?.() ?? Date.now()).toISOString();

  await ensurePrivateDir(options.rootDir);
  await ensurePrivateDir(paths.dir);
  let stoppedRuns = 0;

  if (secret.type === 'claude-oauth-token') {
    // Isolated config dir: a stale login in `~/.claude` (or an `apiKeyHelper`
    // in its settings) must not outrank the installed token.
    await ensurePrivateDir(paths.claudeConfigDir);
    const metadata: StoredMetadata = {
      expiresAt: secret.expiresAt,
      installedAt,
      provider,
      token: secret.token,
      version: STORE_VERSION,
    };
    await writePrivateFile(paths.metadataFile, JSON.stringify(metadata));
  } else if (secret.type === 'codex-auth-json') {
    await ensurePrivateDir(paths.codexHome);
    // The auth.json this install replaces, restored if the install fails, so
    // a failed install never leaves the device running on the new login.
    const previousAuthJson = (await fileExists(paths.codexAuthFile))
      ? await readFile(paths.codexAuthFile, 'utf8')
      : undefined;
    const nextIdentity = codexLoginIdentity(secret.authJson);
    // Same login reinstalled: a run renewing it writes back the same account.
    // No previous login counts as replaced: a run may outlive a removal.
    const replacesLogin =
      nextIdentity === undefined || codexLoginIdentity(previousAuthJson) !== nextIdentity;
    const installId = randomUUID();
    // Whether no later install has replaced this one since (desktop and
    // `lh connect` may both answer install RPCs on the same store).
    const isCurrentInstall = async () =>
      ((await readJson(paths.metadataFile)) as Partial<StoredMetadata> | null)?.installId ===
      installId;
    // Runs leasing from here on wait until this replacement is done, so none
    // can start on the previous login after the scan below.
    const replacement = replacesLogin
      ? await beginAgentCredentialReplacement(paths.runDir)
      : undefined;
    try {
      await writePrivateFile(paths.codexAuthFile, secret.authJson);
      const metadata: StoredMetadata = {
        installId,
        installedAt,
        provider,
        version: STORE_VERSION,
      };
      await writePrivateFile(paths.metadataFile, JSON.stringify(metadata));
      if (replacesLogin) {
        // A run still on the previous login renews it in place and would
        // write it back over this one, so every later run bills the previous
        // account. Runs leased from here on read the new login; stop the
        // earlier ones (some may already be on it), then undo anything they
        // wrote back.
        stoppedRuns = await stopAgentCredentialRuns(
          paths.runDir,
          CODEX_CREDENTIAL_REPLACED_REASON,
          options.runStop,
        );
        const current = await readFile(paths.codexAuthFile, 'utf8').catch(() => undefined);
        // Keep a renewal of the new login (a run started after the first
        // write may have rotated its refresh token); restore anything else.
        const keepsNewLogin =
          current === secret.authJson ||
          (nextIdentity !== undefined && codexLoginIdentity(current) === nextIdentity);
        if (!keepsNewLogin && (await isCurrentInstall())) {
          await writePrivateFile(paths.codexAuthFile, secret.authJson);
        }
      }
    } catch (error) {
      // Undo only this install's own login: a later install may already have
      // replaced it, and restoring the previous one would undo that.
      const current = await readFile(paths.codexAuthFile, 'utf8').catch(() => undefined);
      if (current === secret.authJson) {
        await (
          previousAuthJson === undefined
            ? rm(paths.codexAuthFile, { force: true })
            : writePrivateFile(paths.codexAuthFile, previousAuthJson)
        ).catch(() => {});
      }
      throw error;
    } finally {
      await replacement?.end();
    }
  } else {
    const parsedToken = parseAntigravityTokenJson(secret.tokenJson);
    await ensurePrivateDir(paths.antigravityConfigDir);
    const previousTokenJson = (await fileExists(paths.antigravityTokenFile))
      ? await readFile(paths.antigravityTokenFile, 'utf8')
      : undefined;
    const previousMetadataRaw = (await fileExists(paths.metadataFile))
      ? await readFile(paths.metadataFile, 'utf8')
      : undefined;
    const nextIdentity = antigravityLoginIdentity(secret.tokenJson);
    const replacesLogin =
      nextIdentity === undefined || antigravityLoginIdentity(previousTokenJson) !== nextIdentity;
    const installId = randomUUID();
    const isCurrentInstall = async () =>
      ((await readJson(paths.metadataFile)) as Partial<StoredMetadata> | null)?.installId ===
      installId;
    const replacement = replacesLogin
      ? await beginAgentCredentialReplacement(paths.runDir)
      : undefined;
    try {
      await writePrivateFile(paths.antigravityTokenFile, secret.tokenJson);
      for (const staleFile of paths.antigravityStaleTokenFiles) {
        await rm(staleFile, { force: true });
      }
      const metadata: StoredMetadata = {
        ...(parsedToken.expiry ? { expiresAt: parsedToken.expiry } : {}),
        installId,
        installedAt,
        provider,
        version: STORE_VERSION,
      };
      await writePrivateFile(paths.metadataFile, JSON.stringify(metadata));
      if (replacesLogin) {
        stoppedRuns = await stopAgentCredentialRuns(
          paths.runDir,
          ANTIGRAVITY_CREDENTIAL_REPLACED_REASON,
          options.runStop,
        );
        const current = await readFile(paths.antigravityTokenFile, 'utf8').catch(() => undefined);
        const keepsNewLogin =
          current === secret.tokenJson ||
          (nextIdentity !== undefined && antigravityLoginIdentity(current) === nextIdentity);
        if (await isCurrentInstall()) {
          if (!keepsNewLogin) {
            await writePrivateFile(paths.antigravityTokenFile, secret.tokenJson);
          }
          for (const staleFile of paths.antigravityStaleTokenFiles) {
            await rm(staleFile, { force: true });
          }
        }
      }
    } catch (error) {
      const current = await readFile(paths.antigravityTokenFile, 'utf8').catch(() => undefined);
      if (current === secret.tokenJson) {
        await (
          previousTokenJson === undefined
            ? rm(paths.antigravityTokenFile, { force: true })
            : writePrivateFile(paths.antigravityTokenFile, previousTokenJson)
        ).catch(() => {});
      }
      if (await isCurrentInstall()) {
        await (
          previousMetadataRaw === undefined
            ? rm(paths.metadataFile, { force: true })
            : writePrivateFile(paths.metadataFile, previousMetadataRaw)
        ).catch(() => {});
      }
      throw error;
    } finally {
      await replacement?.end();
    }
  }

  return { installed: true, provider, ...(stoppedRuns > 0 ? { stoppedRuns } : {}) };
};

/**
 * Delete the provider's secret files. For Claude Code and Codex, the managed
 * profile (transcripts, memory, seeded config) stays, so a later reinstall can
 * resume its sessions; without the secret it is never used for a run. For
 * Antigravity, active runs are stopped first and both `<rootDir>/antigravity`
 * and `<antigravityConfigDir>/antigravity-oauth-token*` are removed when an
 * installed credential is present. Idempotent.
 */
export const removeAgentCredential = async (
  params: unknown,
  options: AgentCredentialStoreOptions,
): Promise<RemoveAgentCredentialResult> => {
  const { provider } = parseAgentCredentialProviderParams(params);
  const paths = agentCredentialPaths(options.rootDir, provider, options.homeDir);

  if (provider === 'antigravity') {
    if (!(await pathExists(paths.metadataFile))) return { removed: false };
    const replacement = await beginAgentCredentialReplacement(paths.runDir);
    try {
      await stopAgentCredentialRuns(
        paths.runDir,
        ANTIGRAVITY_CREDENTIAL_REMOVED_REASON,
        options.runStop,
      );
      for (const file of [paths.antigravityTokenFile, ...paths.antigravityStaleTokenFiles]) {
        await rm(file, { force: true });
      }
    } finally {
      await replacement.end();
    }
    await rm(paths.dir, { force: true, recursive: true });
    return { removed: true };
  }

  const secretFiles =
    provider === 'codex' ? [paths.metadataFile, paths.codexAuthFile] : [paths.metadataFile];
  let removed = false;
  for (const file of secretFiles) {
    if (!(await pathExists(file))) continue;
    await rm(file, { force: true });
    removed = true;
  }
  return { removed };
};

export type InstalledAgentCredential =
  | { status: 'missing' }
  /** Something is on disk but cannot be used; a reinstall fixes it. */
  | { status: 'invalid' }
  | {
      antigravityTokenFile: string;
      expiresAt?: string;
      provider: 'antigravity';
      status: 'installed';
    }
  | {
      claudeConfigDir: string;
      expiresAt: string;
      provider: 'claude-code';
      status: 'installed';
      token: string;
    }
  | { codexHome: string; provider: 'codex'; status: 'installed' };

const readJson = async (file: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    return null;
  }
};

export const readInstalledAgentCredential = async (
  provider: DeviceAgentCredentialProvider,
  options: AgentCredentialStoreOptions,
): Promise<InstalledAgentCredential> => {
  const paths = agentCredentialPaths(options.rootDir, provider, options.homeDir);
  const metadata = (await readJson(paths.metadataFile)) as Partial<StoredMetadata> | null;
  if (metadata === undefined) {
    // A Codex secret without its metadata is a damaged install, not "none":
    // treating it as missing would run on the device's own login instead.
    if (provider === 'codex' && (await fileExists(paths.codexAuthFile))) {
      return { status: 'invalid' };
    }
    return { status: 'missing' };
  }
  if (!metadata || metadata.provider !== provider) return { status: 'invalid' };

  if (provider === 'claude-code') {
    if (
      typeof metadata.token !== 'string' ||
      !metadata.token ||
      typeof metadata.expiresAt !== 'string' ||
      Number.isNaN(Date.parse(metadata.expiresAt))
    ) {
      return { status: 'invalid' };
    }
    return {
      claudeConfigDir: paths.claudeConfigDir,
      expiresAt: metadata.expiresAt,
      provider,
      status: 'installed',
      token: metadata.token,
    };
  }

  if (provider === 'codex') {
    if (!(await fileExists(paths.codexAuthFile))) return { status: 'invalid' };
    return { codexHome: paths.codexHome, provider, status: 'installed' };
  }

  if (!(await fileExists(paths.antigravityTokenFile))) return { status: 'invalid' };
  let parsed: ParsedAntigravityTokenFile;
  try {
    parsed = parseAntigravityTokenJson(await readFile(paths.antigravityTokenFile, 'utf8'));
  } catch {
    return { status: 'invalid' };
  }
  return {
    antigravityTokenFile: paths.antigravityTokenFile,
    ...(parsed.expiry ? { expiresAt: parsed.expiry } : {}),
    provider,
    status: 'installed',
  };
};

/**
 * Whether anything is installed for `provider`, without reading the secret:
 * only the presence of its files is checked.
 */
export const hasInstalledAgentCredential = async (
  provider: DeviceAgentCredentialProvider,
  options: AgentCredentialStoreOptions,
): Promise<boolean> => {
  const paths = agentCredentialPaths(options.rootDir, provider, options.homeDir);
  if (await pathExists(paths.metadataFile)) return true;
  return provider === 'codex' && (await pathExists(paths.codexAuthFile));
};

/**
 * Create (owner-only) and return the Claude Code profile dir that runs on a
 * server credential use, the same one an installed credential runs in, so
 * sessions resume across both. Writes no secret.
 */
export const prepareClaudeCredentialConfigDir = async (rootDir: string): Promise<string> => {
  const paths = agentCredentialPaths(rootDir, 'claude-code');
  await ensurePrivateDir(rootDir);
  await ensurePrivateDir(paths.dir);
  await ensurePrivateDir(paths.claudeConfigDir);
  return paths.claudeConfigDir;
};

/**
 * Create (owner-only) and return the `CODEX_HOME` that Codex runs on a relay
 * credential use. Kept apart from the installed credential's home, which holds
 * an `auth.json`; this one holds no secret (the run token stays in the child's
 * env), only the relay provider and the user's own settings.
 *
 * One home per relay base URL: its `config.toml` names the relay, so runs on
 * different relays started together must never read each other's. Runs on the
 * same relay write the same provider and can share it (and its sessions).
 */
export const prepareCodexRelayHome = async (rootDir: string, baseUrl: string): Promise<string> => {
  const dir = path.join(rootDir, 'codex-relay');
  const relayDir = path.join(dir, createHash('sha256').update(baseUrl).digest('hex').slice(0, 16));
  const home = path.join(relayDir, 'home');
  await ensurePrivateDir(rootDir);
  await ensurePrivateDir(dir);
  await ensurePrivateDir(relayDir);
  await ensurePrivateDir(home);
  return home;
};

/**
 * Create (owner-only) and return the `--gemini-dir` that Antigravity runs on a
 * relay credential use. Kept under `<rootDir>/antigravity/relay-gemini` with
 * its own `antigravity-cli/settings.json` pinning `modelProvider: "gemini"`;
 * holds no secret (the run token stays in the child's env only).
 */
export const prepareAntigravityRelayGeminiDir = async (rootDir: string): Promise<string> => {
  const dir = path.join(rootDir, 'antigravity');
  const geminiDir = path.join(dir, 'relay-gemini');
  const appDataDir = path.join(geminiDir, 'antigravity-cli');
  await ensurePrivateDir(rootDir);
  await ensurePrivateDir(dir);
  await ensurePrivateDir(geminiDir);
  await ensurePrivateDir(appDataDir);
  return geminiDir;
};

/** Refresh token of a placeholder login: never valid, so `agy` can never renew it on its own. */
export const ANTIGRAVITY_LOOPBACK_PLACEHOLDER_REFRESH_TOKEN = 'lobehub-local-proxy-no-refresh';

/**
 * Create (owner-only) the `--gemini-dir` of one Antigravity run behind the
 * local Cloud Code proxy, and write its placeholder login: the access token is
 * the run's own proxy token (worthless once the run ends), the refresh token
 * a placeholder Google refuses. The real Google token never reaches disk.
 *
 * One directory per proxy URL (its port is unique among live proxies), so
 * concurrent runs never read each other's placeholder login.
 */
export const prepareAntigravityLoopbackGeminiDir = async (
  rootDir: string,
  login: { baseUrl: string; email?: string; expiresAt: string; runToken: string },
): Promise<string> => {
  const dir = path.join(rootDir, 'antigravity');
  const loopbackDir = path.join(dir, 'loopback-gemini');
  const geminiDir = path.join(
    loopbackDir,
    createHash('sha256').update(login.baseUrl).digest('hex').slice(0, 16),
  );
  const appDataDir = path.join(geminiDir, 'antigravity-cli');
  await ensurePrivateDir(rootDir);
  await ensurePrivateDir(dir);
  await ensurePrivateDir(loopbackDir);
  await ensurePrivateDir(geminiDir);
  await ensurePrivateDir(appDataDir);
  const tokenFile = path.join(appDataDir, ANTIGRAVITY_TOKEN_FILE);
  await writeFile(
    tokenFile,
    `${JSON.stringify({
      auth_method: 'consumer',
      ...(login.email ? { id_token_email: login.email } : {}),
      token: {
        access_token: login.runToken,
        expiry: new Date(Date.parse(login.expiresAt)).toISOString(),
        refresh_token: ANTIGRAVITY_LOOPBACK_PLACEHOLDER_REFRESH_TOKEN,
        token_type: 'Bearer',
      },
    })}\n`,
    { mode: FILE_MODE },
  );
  await chmod(tokenFile, FILE_MODE);
  return geminiDir;
};

export const isAgentCredentialExpired = (expiresAt: string, now: number) =>
  Date.parse(expiresAt) <= now;
