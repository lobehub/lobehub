import { isRecord, pickNonEmptyString } from '@lobechat/utils/object';

/** Env a device hands `lh hetero exec` a hosted ChatGPT login in; it never reaches Codex's own env. */
export const CODEX_HOSTED_LOGIN_ENV = 'LOBEHUB_CODEX_HOSTED_LOGIN';

/** A ChatGPT access token the host owns; Codex cannot renew it. */
export interface CodexHostedLogin {
  accessToken: string;
  chatgptAccountId: string;
  chatgptPlanType?: string;
}

export const serializeCodexHostedLogin = (login: CodexHostedLogin): string => JSON.stringify(login);

/**
 * Take the hosted login out of `env`, so nothing started later inherits it. A malformed one throws:
 * the run must not fall back to another login.
 */
export const takeCodexHostedLogin = (env: NodeJS.ProcessEnv): CodexHostedLogin | undefined => {
  const raw = env[CODEX_HOSTED_LOGIN_ENV];
  delete env[CODEX_HOSTED_LOGIN_ENV];
  if (!raw) return;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    value = undefined;
  }
  const accessToken = isRecord(value) ? pickNonEmptyString(value.accessToken) : undefined;
  const chatgptAccountId = isRecord(value) ? pickNonEmptyString(value.chatgptAccountId) : undefined;
  // Never quote the value: it holds the token.
  if (!accessToken || !chatgptAccountId) throw new Error('The hosted Codex login is malformed.');
  const chatgptPlanType = isRecord(value) ? pickNonEmptyString(value.chatgptPlanType) : undefined;
  return { accessToken, chatgptAccountId, ...(chatgptPlanType && { chatgptPlanType }) };
};
