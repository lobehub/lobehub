import { execFile } from 'node:child_process';

import { cliFetch } from '../../api/fetch';
import { getValidToken } from '../../auth/refresh';
import { pickAuthSource } from '../../auth/source';
import { normalizeServerUrl, resolveServerUrl } from '../../settings';
import type { LocalWrappedUploadPayload, PublishedWrappedSnapshot } from './types';

const SAFE_UPLOAD_BYTE_LIMIT = 240_000;

const resolveOptionalAuthHeaders = async (
  anonymous: boolean,
): Promise<{ authenticated: boolean; headers: Record<string, string> }> => {
  if (anonymous) return { authenticated: false, headers: {} };

  const source = pickAuthSource();
  if (source.kind === 'env-jwt' && source.token) {
    return { authenticated: true, headers: { 'Oidc-Auth': source.token } };
  }
  if (source.kind === 'env-api-key' && source.token) {
    throw new Error(
      "LOBEHUB_CLI_API_KEY is not supported by 'lh wrapped' snapshot publishing. Run 'lh login' or pass '--anonymous'.",
    );
  }
  if (!source.token) {
    return { authenticated: false, headers: {} };
  }

  const refreshed = await getValidToken();
  if (refreshed.status === 'ok') {
    return {
      authenticated: true,
      headers: { 'Oidc-Auth': refreshed.credentials.accessToken },
    };
  }
  if (refreshed.status === 'no-login' || refreshed.status === 'agent-run') {
    return { authenticated: false, headers: {} };
  }

  throw new Error(
    `Failed to refresh stored LobeHub credentials (${refreshed.status}: ${refreshed.detail}). Run 'lh login' to re-authenticate, or pass '--anonymous' to publish without account linking.`,
  );
};

/**
 * Ensures the serialized upload stays comfortably below the server's 256 KB limit.
 * When a developer has many heavily active local agents with full daily/weekly stories,
 * strips per-agent timeline series while keeping every agent's summary stats intact.
 */
const prepareUploadPayload = (
  payload: LocalWrappedUploadPayload,
): { body: string; compacted: boolean } => {
  const fullBody = JSON.stringify(payload);
  if (Buffer.byteLength(fullBody, 'utf8') <= SAFE_UPLOAD_BYTE_LIMIT || !payload.stories?.length) {
    return { body: fullBody, compacted: false };
  }

  const { stories: _omitted, ...compactPayload } = payload;
  return { body: JSON.stringify(compactPayload), compacted: true };
};

export const publishWrappedPayload = async (params: {
  anonymous?: boolean;
  payload: LocalWrappedUploadPayload;
  serverUrl?: string;
}): Promise<PublishedWrappedSnapshot> => {
  const baseUrl = normalizeServerUrl(params.serverUrl) || resolveServerUrl();
  const { headers: authHeaders } = await resolveOptionalAuthHeaders(Boolean(params.anonymous));
  const { body, compacted } = prepareUploadPayload(params.payload);

  if (compacted) {
    console.warn(
      'Note: local scan exceeded 240 KB with full daily timelines; uploaded compact summary stats without per-agent timeline series.',
    );
  }

  const response = await cliFetch(`${baseUrl}/webapi/wrapped/snapshots`, {
    body,
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
    },
    method: 'POST',
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => '');
    let errorCode = '';
    try {
      const parsed = JSON.parse(bodyText) as { error?: string; message?: string };
      errorCode = parsed.message || parsed.error || '';
    } catch {
      errorCode = bodyText.slice(0, 200);
    }

    if (response.status === 401) {
      throw new Error(
        `Authentication expired (${errorCode || '401'}). Run 'lh login' or retry with '--anonymous'.`,
      );
    }
    if (response.status === 413) {
      throw new Error(
        'Snapshot payload exceeded the server size limit. Retry with `--no-stories` to upload compact agent stats.',
      );
    }
    if (response.status === 429) {
      throw new Error('Upload rate limit reached. Please wait a bit and try again.');
    }
    throw new Error(
      `Failed to publish wrapped snapshot (HTTP ${response.status}${errorCode ? `: ${errorCode}` : ''})`,
    );
  }

  const published = (await response.json()) as PublishedWrappedSnapshot;
  // Validate the returned URL scheme before surfacing or opening it.
  try {
    const parsedUrl = new URL(published.url);
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('unsupported protocol');
    }
  } catch {
    throw new Error(`Server returned an invalid Wrapped URL: ${String(published.url)}`);
  }

  return published;
};

/**
 * Opens a validated HTTP(S) URL in the user's default browser without invoking a shell.
 * On Windows, uses rundll32 directly instead of `cmd /c` to avoid shell metacharacter parsing.
 */
export const openUrlInBrowser = async (url: string): Promise<boolean> => {
  let safeUrl: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    safeUrl = parsed.href;
  } catch {
    return false;
  }

  const cmd =
    process.platform === 'darwin'
      ? { args: [safeUrl], bin: 'open' }
      : process.platform === 'win32'
        ? { args: ['url.dll,FileProtocolHandler', safeUrl], bin: 'rundll32' }
        : { args: [safeUrl], bin: 'xdg-open' };

  return new Promise((resolve) => {
    execFile(cmd.bin, cmd.args, (error) => resolve(!error));
  });
};
