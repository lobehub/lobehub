import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  CODEX_HOSTED_LOGIN_ENV,
  serializeCodexHostedLogin,
} from '@lobechat/heterogeneous-agents/codexHostedLogin';
import { ANTIGRAVITY_RELAY_GEMINI_DIR_ENV } from '@lobechat/heterogeneous-agents/protocol';
import type {
  AgentRunAnthropicRelaySecret,
  AgentRunChatGPTTokensSecret,
  AgentRunClaudeOAuthSecret,
  AgentRunCredential,
  AgentRunGeminiRelaySecret,
  AgentRunOpenAIRelaySecret,
} from '@lobechat/types';

import { seedAntigravityProfile, seedClaudeProfile, seedCodexProfile } from './profile';
import { AGENT_CREDENTIAL_RUN_DIR_ENV } from './runLease';
import {
  agentCredentialRunDirFor,
  type AgentCredentialStoreOptions,
  isAgentCredentialExpired,
  prepareAntigravityLoopbackGeminiDir,
  prepareAntigravityRelayGeminiDir,
  prepareClaudeCredentialConfigDir,
  prepareCodexRelayHome,
  readInstalledAgentCredential,
} from './store';

/**
 * Env that would otherwise outrank `CLAUDE_CODE_OAUTH_TOKEN`: an API key or
 * bearer token, a proxy base URL, or a third-party cloud backend. A run on an
 * installed credential drops them so it cannot quietly bill something else.
 */
const CLAUDE_CODE_CREDENTIAL_OVERRIDDEN_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_FOUNDRY',
  'CLAUDE_CODE_USE_MANTLE',
  'CLAUDE_CODE_USE_VERTEX',
] as const;

/**
 * Spawn env for Claude Code on a server credential, installed or per run.
 *
 * Deliberately without `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`: on Linux it makes
 * Claude Code refuse to start without bubblewrap, and with it every Bash call
 * runs in a sandbox that protects files such as `package.json` and `.npmrc`,
 * which ordinary coding on the device needs to change.
 */
const claudeCredentialSpawnEnv = (token: string, claudeConfigDir: string) =>
  ({
    env: {
      CLAUDE_CODE_OAUTH_TOKEN: token,
      CLAUDE_CONFIG_DIR: claudeConfigDir,
    },
    kind: 'spawn',
    unsetEnv: [...CLAUDE_CODE_CREDENTIAL_OVERRIDDEN_ENV],
  }) satisfies AgentCredentialSpawnEnv;

/**
 * API keys that would authenticate (and bill) instead of the `auth.json`
 * login: `codex exec` prefers `CODEX_API_KEY`, and `OPENAI_API_KEY` reaches
 * the OpenAI provider. The managed Desktop Codex driver drops it too.
 */
const CODEX_CREDENTIAL_OVERRIDDEN_ENV = ['CODEX_API_KEY', 'OPENAI_API_KEY'] as const;

/**
 * Env vars that would authenticate Antigravity against a Gemini API key /
 * custom endpoint or ADC instead of an installed OAuth login.
 */
export const ANTIGRAVITY_CREDENTIAL_OVERRIDDEN_ENV = [
  'AGY_ADC_AUTH',
  'GEMINI_API_KEY',
  'GOOGLE_GEMINI_BASE_URL',
] as const;

/**
 * Env vars that would conflict with `GEMINI_API_KEY` + `GOOGLE_GEMINI_BASE_URL`
 * on a `gemini-relay` Antigravity run.
 */
const ANTIGRAVITY_RELAY_OVERRIDDEN_ENV = [
  'AGY_ADC_AUTH',
  'AGY_CLI_FORCE_FILE_TOKEN_STORAGE',
  'GOOGLE_API_KEY',
] as const;

export type AgentCredentialSpawnEnv =
  /** No credential installed for this agent: spawn as before. */
  | { kind: 'none' }
  /** Spawn with `env` set and every `unsetEnv` key removed from the inherited env. */
  | { env: Record<string, string>; kind: 'spawn'; unsetEnv: string[] }
  /** A credential is installed but unusable: fail the run, never fall back. */
  | { kind: 'reject'; reason: string };

const NONE: AgentCredentialSpawnEnv = { kind: 'none' };

export interface ResolveAgentCredentialSpawnEnvOptions extends AgentCredentialStoreOptions {
  /** Env the agent would inherit; locates the user's own config to seed from. */
  inheritedEnv?: Record<string, string | undefined>;
  /**
   * Skip linking host-local content entries (skills, instructions, plugins,
   * commands, agents, prompts) and host MCP servers into the managed profile,
   * and unlink stale copies from earlier runs. Used by cross-device Brain-Hand
   * (`device-exec`) runs.
   */
  isolateHostContent?: boolean;
}

/**
 * Turn the credential installed for `agentType` into spawn env for its run.
 *
 * Precedence: an installed credential wins over the device's own logins and
 * over server account routing, because the server installed it for exactly
 * this purpose. An expired or damaged credential rejects the run instead of
 * letting it fall back to whatever login the device happens to hold; removing
 * the credential restores the device's own login.
 */
export const resolveAgentCredentialSpawnEnv = async (
  agentType: string,
  options: ResolveAgentCredentialSpawnEnvOptions,
): Promise<AgentCredentialSpawnEnv> => {
  if (agentType !== 'claude-code' && agentType !== 'codex' && agentType !== 'antigravity') {
    return NONE;
  }
  // The common case is no credential at all: answer it without async I/O, so
  // a spawn on a device that never had one is not delayed by a file read.
  if (!existsSync(path.join(options.rootDir, agentType))) return NONE;

  const credential = await readInstalledAgentCredential(agentType, options).catch(
    () => ({ status: 'invalid' }) as const,
  );
  const label =
    agentType === 'claude-code' ? 'Claude Code' : agentType === 'codex' ? 'Codex' : 'Antigravity';
  const seed = {
    env: options.inheritedEnv ?? process.env,
    homeDir: options.homeDir,
    isolateHostContent: options.isolateHostContent,
  };
  if (credential.status === 'missing') return NONE;
  if (credential.status === 'invalid') {
    return {
      kind: 'reject',
      reason: `The ${label} credential installed on this device is unreadable. Reinstall it from LobeHub, or remove it to use this device's own login.`,
    };
  }

  if (credential.provider === 'claude-code') {
    const now = options.now?.() ?? Date.now();
    if (isAgentCredentialExpired(credential.expiresAt, now)) {
      return {
        kind: 'reject',
        reason: `The Claude Code credential installed on this device expired at ${credential.expiresAt}. Reinstall it from LobeHub, or remove it to use this device's own login.`,
      };
    }
    await seedClaudeProfile(credential.claudeConfigDir, seed);
    return claudeCredentialSpawnEnv(credential.token, credential.claudeConfigDir);
  }

  if (credential.provider === 'antigravity') {
    return {
      env: {
        // The run wrapper leases the login here, so replacing or removing it
        // can stop runs that would otherwise write the old login back.
        [AGENT_CREDENTIAL_RUN_DIR_ENV]: agentCredentialRunDirFor(options.rootDir, 'antigravity'),
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
      },
      kind: 'spawn',
      unsetEnv: [...ANTIGRAVITY_CREDENTIAL_OVERRIDDEN_ENV],
    };
  }

  try {
    await seedCodexProfile(credential.codexHome, seed);
  } catch {
    return {
      kind: 'reject',
      reason: `Could not prepare the Codex profile for the credential installed on this device. Reinstall it from LobeHub, or remove it to use this device's own login.`,
    };
  }
  return {
    env: {
      // The run wrapper leases the login here, so replacing it can stop runs
      // that would otherwise write the old login back (see `runLease.ts`).
      [AGENT_CREDENTIAL_RUN_DIR_ENV]: agentCredentialRunDirFor(options.rootDir, 'codex'),
      CODEX_HOME: credential.codexHome,
    },
    kind: 'spawn',
    unsetEnv: [...CODEX_CREDENTIAL_OVERRIDDEN_ENV],
  };
};

/**
 * Spawn env for Claude Code on a relay credential: model requests go to the
 * relay with the run token, so the real account credential never reaches this
 * device. Every other way to authenticate is removed, so the run cannot quietly
 * use a login the device happens to hold, and non-essential traffic (telemetry,
 * auto-update checks) stays off so the CLI talks only to the relay.
 */
const claudeRelaySpawnEnv = (secret: AgentRunAnthropicRelaySecret, claudeConfigDir: string) =>
  ({
    env: {
      ANTHROPIC_AUTH_TOKEN: secret.token,
      ANTHROPIC_BASE_URL: secret.baseUrl,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      CLAUDE_CONFIG_DIR: claudeConfigDir,
    },
    kind: 'spawn',
    unsetEnv: [
      ...CLAUDE_CODE_CREDENTIAL_OVERRIDDEN_ENV.filter(
        (key) => key !== 'ANTHROPIC_AUTH_TOKEN' && key !== 'ANTHROPIC_BASE_URL',
      ),
      'CLAUDE_CODE_OAUTH_TOKEN',
    ],
  }) satisfies AgentCredentialSpawnEnv;

/** Env the Codex relay provider reads the run token from (named in its config, never stored). */
export const CODEX_RELAY_TOKEN_ENV = 'LOBEHUB_CODEX_RELAY_TOKEN';

/**
 * Spawn env for Codex on a relay credential: a `CODEX_HOME` whose config selects the relay as
 * the only provider, and the run token in the env the provider reads. Every API key the CLI
 * would otherwise authenticate with is removed, so the run cannot bill another account.
 */
const codexRelaySpawnEnv = (secret: AgentRunOpenAIRelaySecret, codexHome: string) =>
  ({
    env: { [CODEX_RELAY_TOKEN_ENV]: secret.token, CODEX_HOME: codexHome },
    kind: 'spawn',
    unsetEnv: [...CODEX_CREDENTIAL_OVERRIDDEN_ENV],
  }) satisfies AgentCredentialSpawnEnv;

/**
 * Spawn env for Codex on the ChatGPT login LobeHub keeps for the run's owner. It runs in the
 * device's own `CODEX_HOME`, so config, skills and sessions carry over, while a login saved there
 * is neither used nor changed. `lh hetero exec` hands the token to Codex over its protocol.
 */
const codexHostedLoginSpawnEnv = (secret: AgentRunChatGPTTokensSecret) =>
  ({
    env: {
      [CODEX_HOSTED_LOGIN_ENV]: serializeCodexHostedLogin({
        accessToken: secret.token,
        chatgptAccountId: secret.accountId,
        ...(secret.planType && { chatgptPlanType: secret.planType }),
      }),
    },
    kind: 'spawn',
    unsetEnv: [...CODEX_CREDENTIAL_OVERRIDDEN_ENV],
  }) satisfies AgentCredentialSpawnEnv;

/**
 * Spawn env for Antigravity on a Gemini relay credential: an isolated
 * `--gemini-dir` (handed through `ANTIGRAVITY_RELAY_GEMINI_DIR_ENV` and
 * stripped before spawning `agy`) whose `antigravity-cli/settings.json` pins
 * `modelProvider: "gemini"`, plus `GEMINI_API_KEY` / `GOOGLE_GEMINI_BASE_URL`.
 */
const antigravityRelaySpawnEnv = (secret: AgentRunGeminiRelaySecret, geminiDir: string) =>
  ({
    env: {
      [ANTIGRAVITY_RELAY_GEMINI_DIR_ENV]: geminiDir,
      GEMINI_API_KEY: secret.token,
      GOOGLE_GEMINI_BASE_URL: secret.baseUrl,
    },
    kind: 'spawn',
    unsetEnv: [...ANTIGRAVITY_RELAY_OVERRIDDEN_ENV],
  }) satisfies AgentCredentialSpawnEnv;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

/** Plain HTTP to this machine only: the URL of a proxy `lh connect` started for the run. */
const isLoopbackProxyUrl = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === 'http:' &&
      LOOPBACK_HOSTS.has(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
};

/**
 * An Antigravity run behind `lh connect`'s local Cloud Code proxy, as the proxy hands it on:
 * `token` is the run's proxy token, never the Google one.
 */
export interface AntigravityLoopbackRunSecret {
  baseUrl: string;
  email?: string;
  expiresAt: string;
  token: string;
  type: 'antigravity-oauth-local-proxy';
}

/**
 * Spawn env for Antigravity behind the local Cloud Code proxy: the isolated
 * `--gemini-dir` with the placeholder login, `CLOUD_CODE_URL` at the proxy,
 * file token storage, and no key or endpoint that would bypass it.
 */
const antigravityLoopbackSpawnEnv = (baseUrl: string, geminiDir: string) =>
  ({
    env: {
      [ANTIGRAVITY_RELAY_GEMINI_DIR_ENV]: geminiDir,
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
      CLOUD_CODE_URL: baseUrl,
    },
    kind: 'spawn',
    unsetEnv: [...ANTIGRAVITY_CREDENTIAL_OVERRIDDEN_ENV, 'GOOGLE_API_KEY'],
  }) satisfies AgentCredentialSpawnEnv;

/**
 * A relay base URL the device accepts: HTTPS, or plain HTTP to this machine
 * for local development. Credentials in the URL are refused so they cannot
 * end up in process listings or logs.
 */
const isRelayBaseUrl = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password || url.search || url.hash) return false;
  return (
    url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))
  );
};

type RunSecret =
  | { secret: AgentRunAnthropicRelaySecret; type: 'anthropic-relay' }
  | { secret: AntigravityLoopbackRunSecret; type: 'antigravity-oauth-local-proxy' }
  | { secret: AgentRunChatGPTTokensSecret; type: 'chatgpt-auth-tokens' }
  | { secret: AgentRunClaudeOAuthSecret; type: 'claude-oauth-token' }
  | { secret: AgentRunGeminiRelaySecret; type: 'gemini-relay' }
  | { secret: AgentRunOpenAIRelaySecret; type: 'openai-relay' };

/** The agent type each run credential provider is for. */
const RUN_CREDENTIAL_LABEL: Record<string, string> = {
  'antigravity': 'Antigravity',
  'claude-code': 'Claude Code',
  'codex': 'Codex',
};

/** The run secret when it is well formed and meant for `agentType`; `undefined` otherwise. */
const parseRunSecret = (
  agentType: string,
  runCredential: AgentRunCredential,
): RunSecret | undefined => {
  if (runCredential.provider !== agentType) return undefined;
  const secret = (runCredential as unknown as { secret?: Record<string, unknown> }).secret;
  if (
    !secret ||
    typeof secret.token !== 'string' ||
    !secret.token.trim() ||
    typeof secret.expiresAt !== 'string' ||
    Number.isNaN(Date.parse(secret.expiresAt))
  ) {
    return undefined;
  }
  const token = secret.token.trim();
  const expiresAt = secret.expiresAt;
  if (agentType === 'antigravity') {
    if (secret.type === 'antigravity-oauth-local-proxy') {
      // Only the form `lh connect` hands on after starting the proxy; the server's own form
      // (no `baseUrl`) carries the real token and must never reach `agy`.
      if (!isLoopbackProxyUrl(secret.baseUrl)) return undefined;
      return {
        secret: {
          baseUrl: secret.baseUrl,
          ...(typeof secret.email === 'string' && secret.email ? { email: secret.email } : {}),
          expiresAt,
          token,
          type: 'antigravity-oauth-local-proxy',
        },
        type: 'antigravity-oauth-local-proxy',
      };
    }
    return secret.type === 'gemini-relay' && isRelayBaseUrl(secret.baseUrl)
      ? {
          secret: { baseUrl: secret.baseUrl, expiresAt, token, type: 'gemini-relay' },
          type: 'gemini-relay',
        }
      : undefined;
  }
  if (agentType === 'codex') {
    if (secret.type === 'chatgpt-auth-tokens') {
      if (typeof secret.accountId !== 'string' || !secret.accountId) return undefined;
      return {
        secret: {
          accountId: secret.accountId,
          expiresAt,
          ...(typeof secret.planType === 'string' && { planType: secret.planType }),
          token,
          type: 'chatgpt-auth-tokens',
        },
        type: 'chatgpt-auth-tokens',
      };
    }
    return secret.type === 'openai-relay' && isRelayBaseUrl(secret.baseUrl)
      ? {
          secret: { baseUrl: secret.baseUrl, expiresAt, token, type: 'openai-relay' },
          type: 'openai-relay',
        }
      : undefined;
  }
  if (secret.type === 'claude-oauth-token') {
    return { secret: { expiresAt, token, type: 'claude-oauth-token' }, type: 'claude-oauth-token' };
  }
  if (secret.type === 'anthropic-relay' && isRelayBaseUrl(secret.baseUrl)) {
    return {
      secret: { baseUrl: secret.baseUrl, expiresAt, token, type: 'anthropic-relay' },
      type: 'anthropic-relay',
    };
  }
  return undefined;
};

/**
 * Turn the credential the server sent with one run into spawn env for it.
 * The token stays in memory and the child's env only; nothing is written
 * except the seeded profile dir the installed credential also runs in, so
 * sessions resume across both.
 *
 * - `claude-oauth-token`: Claude Code runs on the token itself.
 * - `anthropic-relay`: Claude Code runs against the relay with a run token,
 *   and the account credential stays on the server.
 * - `openai-relay`: Codex runs against the relay with a run token, through a
 *   provider defined in a `CODEX_HOME` kept for relay runs.
 * - `chatgpt-auth-tokens`: Codex signs in with the access token over its
 *   app-server protocol, in the device's own `CODEX_HOME`.
 * - `gemini-relay`: Antigravity runs against the relay with a run token,
 *   through an isolated `--gemini-dir` pinning `modelProvider: "gemini"`.
 * - `antigravity-oauth-local-proxy` (with a loopback `baseUrl`): Antigravity
 *   runs on a placeholder Google login against `lh connect`'s local Cloud
 *   Code proxy (`CLOUD_CODE_URL`), which holds the real token.
 *
 * `none` when the run carries no credential for its agent (then the caller
 * resolves the installed credential as before). Otherwise it outranks an
 * installed credential and account routing; an expired, malformed or unknown
 * one rejects the run instead of
 * falling back to another login. Reasons never contain the token.
 */
export const resolveRunCredentialSpawnEnv = async (
  agentType: string,
  runCredential: AgentRunCredential | undefined,
  options: ResolveAgentCredentialSpawnEnvOptions,
): Promise<AgentCredentialSpawnEnv> => {
  const label = RUN_CREDENTIAL_LABEL[agentType];
  // A credential for another agent is not this run's: it runs as if none was sent.
  if (!runCredential || !label || runCredential.provider !== agentType) return NONE;

  const parsed = parseRunSecret(agentType, runCredential);
  if (!parsed) {
    return {
      kind: 'reject',
      reason: `The ${label} credential LobeHub sent for this run is malformed.`,
    };
  }

  const now = options.now?.() ?? Date.now();
  if (isAgentCredentialExpired(parsed.secret.expiresAt, now)) {
    return {
      kind: 'reject',
      reason: `The ${label} credential LobeHub sent for this run expired at ${new Date(parsed.secret.expiresAt).toISOString()}. Contact the LobeHub team to renew it.`,
    };
  }

  const seed = {
    env: options.inheritedEnv ?? process.env,
    homeDir: options.homeDir,
    isolateHostContent: options.isolateHostContent,
  };
  if (parsed.type === 'gemini-relay') {
    try {
      const geminiDir = await prepareAntigravityRelayGeminiDir(options.rootDir);
      await seedAntigravityProfile(geminiDir, seed);
      return antigravityRelaySpawnEnv(parsed.secret, geminiDir);
    } catch {
      return {
        kind: 'reject',
        reason: 'Could not prepare the Antigravity profile for this run on this device.',
      };
    }
  }

  if (parsed.type === 'antigravity-oauth-local-proxy') {
    try {
      const geminiDir = await prepareAntigravityLoopbackGeminiDir(options.rootDir, {
        baseUrl: parsed.secret.baseUrl,
        email: parsed.secret.email,
        expiresAt: parsed.secret.expiresAt,
        runToken: parsed.secret.token,
      });
      await seedAntigravityProfile(geminiDir, seed, { login: 'cloud-code-loopback' });
      return antigravityLoopbackSpawnEnv(parsed.secret.baseUrl, geminiDir);
    } catch {
      return {
        kind: 'reject',
        reason: 'Could not prepare the Antigravity profile for this run on this device.',
      };
    }
  }

  if (parsed.type === 'chatgpt-auth-tokens') return codexHostedLoginSpawnEnv(parsed.secret);

  if (parsed.type === 'openai-relay') {
    try {
      const codexHome = await prepareCodexRelayHome(options.rootDir, parsed.secret.baseUrl);
      await seedCodexProfile(codexHome, seed, {
        baseUrl: parsed.secret.baseUrl,
        envKey: CODEX_RELAY_TOKEN_ENV,
      });
      return codexRelaySpawnEnv(parsed.secret, codexHome);
    } catch {
      return {
        kind: 'reject',
        reason: 'Could not prepare the Codex profile for this run on this device.',
      };
    }
  }

  let claudeConfigDir: string;
  try {
    claudeConfigDir = await prepareClaudeCredentialConfigDir(options.rootDir);
    await seedClaudeProfile(claudeConfigDir, seed);
  } catch {
    return {
      kind: 'reject',
      reason: 'Could not prepare the Claude Code profile for this run on this device.',
    };
  }
  return parsed.type === 'anthropic-relay'
    ? claudeRelaySpawnEnv(parsed.secret, claudeConfigDir)
    : claudeCredentialSpawnEnv(parsed.secret.token, claudeConfigDir);
};
