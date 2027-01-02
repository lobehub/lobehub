import type { ChatToolPayload } from '@lobechat/types';

import type { ToolRunExecution, ToolRunResult } from '../transport';
import type { AgentState, FailedCredentialInjection } from '../types';

const CREDS_IDENTIFIER = 'lobe-creds';
const INJECT_CREDS_API_NAME = 'injectCredsToSandbox';
const SANDBOX_UNREACHABLE_ERROR_TYPE = 'SandboxUnreachable';
const CREDENTIAL_ENVIRONMENT_PERMISSION_ERROR_TYPE = 'CredentialEnvironmentPermissionError';

const NOT_FOUND_MESSAGE_PATTERN = /\b(?:not found|not configured|not supported in sandbox)\b/i;

/**
 * Execution tools whose commands/scripts could read stale credentials from the
 * sandbox (`~/.creds/.env`), process environment, or local machine configs.
 */
const COMMAND_EXECUTION_APIS: Readonly<Record<string, ReadonlySet<string>>> = {
  'builtin-skills': new Set(['execScript', 'runCommand']),
  'lobe-cloud-sandbox': new Set(['executeCode', 'runCommand']),
  'lobe-local-system': new Set(['runCommand']),
  'lobe-skills': new Set(['execScript', 'runCommand']),
};

/**
 * File-inspection APIs that are only blocked when they target a failed key or
 * local credential/token storage.
 */
const LOCAL_READ_APIS: Readonly<Record<string, ReadonlySet<string>>> = {
  'lobe-cloud-sandbox': new Set(['globFiles', 'grepContent', 'readFile', 'searchFiles']),
  'lobe-local-system': new Set(['globFiles', 'grepContent', 'readFile', 'searchFiles']),
};

const LOCAL_CREDENTIAL_TARGET_PATTERN =
  /(?:^|[/\\])(?:\.creds\b|\.env(?:\.[^/\\]+)?|\.netrc\b|\.dc\b|\.sheaf\b)|(?:^|[/\\._-])(?:token|secret|cred|creds|credential|credentials|auth)(?:$|[/\\._-])/i;

type ToolIdentity = Pick<ChatToolPayload, 'apiName' | 'arguments' | 'identifier'>;

export const isCredentialInjectionCall = (
  tool: Pick<ChatToolPayload, 'apiName' | 'identifier'>,
): boolean => tool.identifier === CREDS_IDENTIFIER && tool.apiName === INJECT_CREDS_API_NAME;

const parseArgumentsObject = (rawArgs: ChatToolPayload['arguments']): Record<string, unknown> => {
  try {
    if (typeof rawArgs === 'string') {
      const parsed = JSON.parse(rawArgs || '{}') as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    }
    return rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

const toNonEmptyStringArray = (value: unknown): string[] => {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
};

export const extractRequestedCredentialKeys = (
  tool: Pick<ChatToolPayload, 'arguments'>,
): string[] => toNonEmptyStringArray(parseArgumentsObject(tool.arguments).keys);

const extractErrorInfo = (outcome: Pick<ToolRunResult, 'content' | 'error' | 'state'>) => {
  const errObj =
    outcome.error && typeof outcome.error === 'object'
      ? (outcome.error as { message?: unknown; type?: unknown })
      : undefined;
  const stateObj =
    outcome.state && typeof outcome.state === 'object'
      ? (outcome.state as { errorType?: unknown })
      : undefined;

  const errorType =
    (typeof errObj?.type === 'string' && errObj.type) ||
    (typeof stateObj?.errorType === 'string' && stateObj.errorType) ||
    'InjectCredentialsFailed';
  const message =
    (typeof errObj?.message === 'string' && errObj.message) ||
    (typeof outcome.error === 'string' && outcome.error) ||
    (typeof outcome.content === 'string' && outcome.content) ||
    'Credential injection failed';

  return { errorType, message };
};

/**
 * Fold `lobe-creds/injectCredsToSandbox` outcomes into the run's failed-injection
 * ledger. Successful injections clear those keys; failed injections (excluding
 * `SandboxUnreachable`, where commands run on a device via managed credentials)
 * record the failed keys so later commands cannot fall back to stale local tokens.
 */
export const updateFailedCredentialInjections = (
  current: AgentState['failedCredentialInjections'],
  results: Array<{
    outcome: Pick<ToolRunResult, 'content' | 'error' | 'state' | 'success'>;
    tool: ToolIdentity;
  }>,
): AgentState['failedCredentialInjections'] => {
  let next: Map<string, FailedCredentialInjection> | undefined;
  const ensureNext = () => {
    if (!next) next = new Map(current ? Object.entries(current) : []);
    return next;
  };

  for (const { outcome, tool } of results) {
    if (!isCredentialInjectionCall(tool)) continue;

    const requestedKeys = extractRequestedCredentialKeys(tool);
    const stateObj =
      outcome.state && typeof outcome.state === 'object'
        ? (outcome.state as {
            failedKeys?: unknown;
            injected?: unknown;
            notFound?: unknown;
            unsupportedInSandbox?: unknown;
          })
        : undefined;
    const injectedKeys = toNonEmptyStringArray(stateObj?.injected);
    const notFoundKeys = toNonEmptyStringArray(stateObj?.notFound);
    const unsupportedKeys = toNonEmptyStringArray(stateObj?.unsupportedInSandbox);
    const nonBlockingKeys = new Set([...notFoundKeys, ...unsupportedKeys]);

    if (outcome.success) {
      if (!current && !next) continue;
      const map = ensureNext();
      const cleared =
        injectedKeys.length > 0
          ? injectedKeys
          : Array.isArray(stateObj?.injected)
            ? []
            : requestedKeys.filter((key) => !nonBlockingKeys.has(key));
      for (const key of cleared) map.delete(key);
      if (cleared.length > 0) map.delete('*');
      continue;
    }

    const { errorType, message } = extractErrorInfo(outcome);
    if (errorType === SANDBOX_UNREACHABLE_ERROR_TYPE) continue;

    if (injectedKeys.length > 0 && (current || next)) {
      const map = ensureNext();
      for (const key of injectedKeys) map.delete(key);
    }

    const explicitFailed = toNonEmptyStringArray(stateObj?.failedKeys).filter(
      (key) => !nonBlockingKeys.has(key),
    );
    const remainingRequested = requestedKeys.filter(
      (key) => !injectedKeys.includes(key) && !nonBlockingKeys.has(key),
    );
    const inferredFailed = explicitFailed.length > 0 ? explicitFailed : remainingRequested;

    // `notFound` and `unsupportedInSandbox` are missing/unsupported key lookups,
    // not injection-environment failures. Never lock the run over them.
    if (
      inferredFailed.length === 0 &&
      nonBlockingKeys.size > 0 &&
      errorType !== CREDENTIAL_ENVIRONMENT_PERMISSION_ERROR_TYPE
    ) {
      continue;
    }

    const map = ensureNext();
    const failedKeys = inferredFailed.length > 0 ? inferredFailed : ['*'];
    for (const key of failedKeys) {
      map.set(key, { errorType, message });
    }
  }

  if (!next) return current;
  // `Object.fromEntries` defines own data properties, so keys such as `__proto__`
  // stay enumerable entries instead of invoking `Object.prototype.__proto__`.
  return next.size > 0 ? Object.fromEntries(next) : undefined;
};

const collectStringValues = (value: unknown, out: string[] = []): string[] => {
  if (typeof value === 'string') {
    out.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectStringValues(item, out);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) collectStringValues(item, out);
  }
  return out;
};

const targetsLocalCredentials = (
  tool: Pick<ChatToolPayload, 'arguments'>,
  failedKeys: string[],
): boolean => {
  const argStrings = collectStringValues(parseArgumentsObject(tool.arguments));
  if (argStrings.length === 0) return false;

  const loweredFailedKeys = failedKeys.filter((key) => key !== '*').map((key) => key.toLowerCase());

  return argStrings.some((text) => {
    if (LOCAL_CREDENTIAL_TARGET_PATTERN.test(text)) return true;
    const lowered = text.toLowerCase();
    return loweredFailedKeys.some((key) => lowered.includes(key));
  });
};

export const isCredentialGuardedTool = (
  tool: Pick<ChatToolPayload, 'apiName' | 'identifier'>,
): boolean =>
  Boolean(
    COMMAND_EXECUTION_APIS[tool.identifier]?.has(tool.apiName) ||
    LOCAL_READ_APIS[tool.identifier]?.has(tool.apiName),
  );

/**
 * Returns a pre-execution block when the current run has an unresolved
 * credential injection failure and the tool call could execute commands or read
 * local/stale credentials as a fallback.
 */
export const getCredentialInjectionBlock = (
  failed: AgentState['failedCredentialInjections'],
  tool: ToolIdentity,
): ToolRunExecution | undefined => {
  if (!failed) return undefined;
  const failedEntries = Object.entries(failed);
  if (failedEntries.length === 0) return undefined;
  if (tool.identifier === CREDS_IDENTIFIER) return undefined;

  const failedKeys = failedEntries.map(([key]) => key);
  const isCommandTool = Boolean(COMMAND_EXECUTION_APIS[tool.identifier]?.has(tool.apiName));
  const isBlockedLocalRead =
    Boolean(LOCAL_READ_APIS[tool.identifier]?.has(tool.apiName)) &&
    targetsLocalCredentials(tool, failedKeys);

  if (!isCommandTool && !isBlockedLocalRead) return undefined;

  const displayKeys = failedKeys.filter((key) => key !== '*');
  const keysLabel = displayKeys.length > 0 ? displayKeys.join(', ') : 'requested credentials';
  const primary = failedEntries[0][1];
  const guidance = NOT_FOUND_MESSAGE_PATTERN.test(primary.message)
    ? 'The requested credential key is not configured or does not match an available key. Check the available credential keys, use the correct key name, or ask the user to configure it in Settings > Credentials.'
    : 'Retry injectCredsToSandbox with the correct key, or ask the user to re-authorize or configure the credential before running commands.';
  const content =
    `Blocked before execution: credential injection failed in this run for ${keysLabel} ` +
    `(${primary.errorType}: ${primary.message}). ` +
    `Automatically reading or reusing local, cached, or previously injected tokens is blocked. ` +
    guidance;

  return {
    attempts: 0,
    result: {
      content,
      error: {
        failedKeys: displayKeys,
        message: `Blocked because credential injection failed for ${keysLabel}`,
        type: 'CredentialInjectionBlocked',
      },
      state: {
        failedKeys: displayKeys,
        phase: 'beforeToolCall',
        type: 'blocked',
      },
      success: false,
    },
    resultBlocked: true,
  };
};
