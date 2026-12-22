export const DEFAULT_LOBEBASE_OAUTH_BASE_URL = 'https://lobebase.com';
export const LOBEBASE_OAUTH_CALLBACK_PATH = '/oauth/callback/lobebase';
export const LOBEBASE_OAUTH_MESSAGE_TYPE = 'LOBEBASE_OAUTH_CALLBACK';
export const LOBEBASE_DESKTOP_HANDOFF_CLIENT = 'lobebase-desktop';

const RESULT_STORAGE_PREFIX = 'lobebase_oauth_result:';
const REDIRECT_TX_STORAGE_PREFIX = 'lobebase_oauth_redirect:';

export interface LobeBasePKCEParams {
  codeChallenge: string;
  codeVerifier: string;
  state: string;
}

export type LobeBaseOAuthHandoffPayload =
  | {
      code: string;
      state: string;
      type: typeof LOBEBASE_OAUTH_MESSAGE_TYPE;
    }
  | {
      error: string;
      state?: string;
      type: typeof LOBEBASE_OAUTH_MESSAGE_TYPE;
    };

export interface LobeBaseRedirectTransaction {
  callbackUrl: string;
  codeVerifier: string;
  returnPath: string;
  state: string;
  workspaceId?: string;
}

const isBrowser = () => typeof window !== 'undefined';

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
};

export const generateLobeBasePKCEParams = async (): Promise<LobeBasePKCEParams> => {
  const verifierBytes = new Uint8Array(32);
  crypto.getRandomValues(verifierBytes);
  const codeVerifier = toBase64Url(verifierBytes);

  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier));
  const codeChallenge = toBase64Url(new Uint8Array(digest));

  const stateBytes = new Uint8Array(24);
  crypto.getRandomValues(stateBytes);
  const state = toBase64Url(stateBytes);

  return { codeChallenge, codeVerifier, state };
};

export const buildLobeBaseAuthorizeUrl = (params: {
  appName?: string;
  authorizeBaseUrl?: string;
  callbackUrl: string;
  codeChallenge: string;
  state: string;
}): string => {
  const baseUrl = (params.authorizeBaseUrl || DEFAULT_LOBEBASE_OAUTH_BASE_URL).replace(/\/+$/, '');
  const url = new URL('/oauth/authorize', baseUrl);
  url.searchParams.set('callback_url', params.callbackUrl);
  url.searchParams.set('code_challenge', params.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', params.state);
  url.searchParams.set('app_name', params.appName || 'LobeHub');
  return url.toString();
};

export const getLobeBaseOAuthResultStorageKey = (state: string) =>
  `${RESULT_STORAGE_PREFIX}${state}`;

export const resolveLobeBaseOAuthHandoffPayload = (
  value: unknown,
): LobeBaseOAuthHandoffPayload | null => {
  if (!value || typeof value !== 'object') return null;

  const payload = value as Record<string, unknown>;
  if (payload.type !== LOBEBASE_OAUTH_MESSAGE_TYPE) return null;

  if (typeof payload.code === 'string' && typeof payload.state === 'string') {
    return {
      code: payload.code,
      state: payload.state,
      type: LOBEBASE_OAUTH_MESSAGE_TYPE,
    };
  }

  if (typeof payload.error === 'string') {
    return {
      error: payload.error,
      state: typeof payload.state === 'string' ? payload.state : undefined,
      type: LOBEBASE_OAUTH_MESSAGE_TYPE,
    };
  }

  return null;
};

export const persistLobeBaseOAuthResult = (payload: LobeBaseOAuthHandoffPayload): boolean => {
  if (!isBrowser() || !payload.state) return false;
  try {
    localStorage.setItem(getLobeBaseOAuthResultStorageKey(payload.state), JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
};

export const readLobeBaseOAuthResult = (state: string): LobeBaseOAuthHandoffPayload | null => {
  if (!isBrowser()) return null;
  try {
    const raw = localStorage.getItem(getLobeBaseOAuthResultStorageKey(state));
    if (!raw) return null;
    return resolveLobeBaseOAuthHandoffPayload(JSON.parse(raw));
  } catch {
    return null;
  }
};

export const clearLobeBaseOAuthResult = (state: string): void => {
  if (!isBrowser()) return;
  try {
    localStorage.removeItem(getLobeBaseOAuthResultStorageKey(state));
  } catch {
    // Ignore storage access errors in restricted browser contexts.
  }
};

const getRedirectTxStorageKey = (state: string) => `${REDIRECT_TX_STORAGE_PREFIX}${state}`;

export const saveLobeBaseRedirectTx = (tx: LobeBaseRedirectTransaction): void => {
  if (!isBrowser()) return;
  try {
    sessionStorage.setItem(getRedirectTxStorageKey(tx.state), JSON.stringify(tx));
  } catch {
    // Ignore storage access errors.
  }
};

export const readLobeBaseRedirectTx = (state: string): LobeBaseRedirectTransaction | null => {
  if (!isBrowser()) return null;
  const key = getRedirectTxStorageKey(state);
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;

    const parsed = JSON.parse(raw) as Partial<LobeBaseRedirectTransaction>;
    if (
      typeof parsed.callbackUrl !== 'string' ||
      typeof parsed.codeVerifier !== 'string' ||
      typeof parsed.returnPath !== 'string' ||
      typeof parsed.state !== 'string'
    ) {
      return null;
    }

    return {
      callbackUrl: parsed.callbackUrl,
      codeVerifier: parsed.codeVerifier,
      returnPath: parsed.returnPath,
      state: parsed.state,
      ...(typeof parsed.workspaceId === 'string' && parsed.workspaceId
        ? { workspaceId: parsed.workspaceId }
        : {}),
    };
  } catch {
    return null;
  }
};

export const clearLobeBaseRedirectTx = (state: string): void => {
  if (!isBrowser()) return;
  try {
    sessionStorage.removeItem(getRedirectTxStorageKey(state));
  } catch {
    // Ignore storage access errors.
  }
};

/**
 * Reads and removes a pending same-tab redirect transaction so a callback
 * can only be exchanged once and popup tabs never inherit it.
 */
export const consumeLobeBaseRedirectTx = (state: string): LobeBaseRedirectTransaction | null => {
  const tx = readLobeBaseRedirectTx(state);
  if (tx) clearLobeBaseRedirectTx(state);
  return tx;
};

export const sanitizeReturnPath = (returnPath: string): string => {
  if (!returnPath.startsWith('/') || returnPath.startsWith('//') || returnPath.includes('\\')) {
    return '/';
  }

  for (let i = 0; i < returnPath.length; i += 1) {
    const code = returnPath.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return '/';
  }

  try {
    const parsed = new URL(returnPath, 'http://local.invalid');
    if (parsed.origin !== 'http://local.invalid') return '/';
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return '/';
  }
};
