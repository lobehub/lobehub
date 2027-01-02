import {
  isVaultFileWireEntry,
  MAX_VAULT_FILE_BYTES,
  type VaultFileWireEntry,
} from '@lobechat/device-control/vault-files';
import {
  isManagedCredentialEnv,
  isManagedCredentialEnvName,
} from '@lobechat/local-file-shell/managed-credential-env';
import { readBlobWithLimit } from '@lobechat/utils/readBlobWithLimit';
import { z } from 'zod';

import { generateTrustedClientToken, type TrustedClientUserInfo } from '@/libs/trusted-client';
import { MarketService } from '@/server/services/market';

const LIST_TIMEOUT_MS = 3000;

const post = async (path: string, identity: TrustedClientUserInfo): Promise<unknown> => {
  const token = await generateTrustedClientToken(identity);
  if (!token) throw new Error('Credential service unavailable');
  const url = new URL(
    `/api/v1/plugins/run-buildin-tools/${path}`,
    process.env.MARKET_BASE_URL || 'https://market.lobehub.com',
  );
  if (url.protocol !== 'https:') throw new Error('Credential service unavailable');
  const response = await fetch(url, {
    cache: 'no-store',
    headers: { 'x-lobe-trust-token': token },
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(8_000),
  });
  if (response.status === 403) return null;
  if (!response.ok) throw new Error('Credential service unavailable');
  return response.json();
};

interface ManagedCredentialScope {
  /** Also the requester's own private credentials of the workspace; see Market's claim. */
  includePrivate?: boolean;
}

const envName = z.string().refine(isManagedCredentialEnvName);

export const lookupManagedCredential = async (
  userId: string,
  workspaceId: string | undefined,
  key: string,
  { includePrivate }: ManagedCredentialScope = {},
) => {
  const claim = {
    key,
    workspaceId: workspaceId ?? null,
    ...(includePrivate && { includePrivate }),
  };
  const result = await post('managed-device-env/lookup', {
    managedDeviceCredentialLookup: claim,
    userId,
    workspaceId,
  });
  const parsed = z
    .object({
      envNames: z.array(envName).min(1).max(32).optional(),
      fileName: z.string().min(1).max(128).optional(),
      id: z.number().int().positive(),
      key: z.literal(key),
      // `oauth`: a vault entry linking the requester's own connected account; Market injects its
      // refreshed access token under the entry's key.
      type: z.enum(['kv-env', 'oauth', 'file']),
    })
    .safeParse(result);
  return parsed.success ? parsed.data : null;
};

/**
 * Metadata-only lookup for a `file` credential owned by `userId` (personal
 * vault, or their private workspace vault when `includePrivate` is set).
 * Never decrypts or downloads the file.
 */
export const lookupOwnFileCredential = async (
  userId: string,
  workspaceId: string | undefined,
  key: string,
  { includePrivate }: ManagedCredentialScope = {},
): Promise<{ fileName?: string; id: number; key: string; type: 'file' } | null> => {
  try {
    const { market } = new MarketService({ userInfo: { userId } });
    const options = () => ({
      headers: { 'x-lobe-credential-view': 'metadata' },
      signal: AbortSignal.timeout(LIST_TIMEOUT_MS),
    });
    const personal = await market.creds.list(options());
    const personalMatch = personal?.data?.find((cred) => cred.key === key && cred.type === 'file');
    if (personalMatch) {
      return {
        fileName: personalMatch.fileName,
        id: personalMatch.id,
        key: personalMatch.key,
        type: 'file',
      };
    }
    if (!workspaceId || !includePrivate) return null;
    const shared = await market.organizations.creds({ workspaceId }).list(options());
    const privateMatch = shared?.data?.find(
      (cred) =>
        cred.key === key &&
        cred.type === 'file' &&
        cred.ownerType !== 'user' &&
        cred.visibility === 'private',
    );
    return privateMatch
      ? {
          fileName: privateMatch.fileName,
          id: privateMatch.id,
          key: privateMatch.key,
          type: 'file',
        }
      : null;
  } catch {
    return null;
  }
};

/** Used only at authenticated device redemption, never by a tool or discovery call. */
export const resolveManagedCredentialEnv = async ({
  credentialId,
  includePrivate,
  key,
  userId,
  workspaceId,
}: ManagedCredentialScope & {
  credentialId: number;
  key: string;
  userId: string;
  workspaceId?: string;
}) => {
  const claim = {
    credentialId,
    key,
    workspaceId: workspaceId ?? null,
    ...(includePrivate && { includePrivate }),
  };
  const result = await post('managed-device-env', {
    managedDeviceCredential: claim,
    userId,
    workspaceId,
  });
  const parsed = z
    .object({ env: z.custom<Record<string, string>>(isManagedCredentialEnv) })
    .safeParse(result);
  return parsed.success ? parsed.data.env : null;
};

/**
 * Resolve a `file` credential owned by `userId` at authenticated redemption
 * time. Downloads the file content over HTTPS within {@link MAX_VAULT_FILE_BYTES}
 * and returns a validated wire entry ready for safe staging on the device.
 */
export const resolveOwnFileCredential = async ({
  key,
  topicId,
  userId,
  workspaceId,
}: {
  credentialId: number;
  key: string;
  topicId: string;
  userId: string;
  workspaceId?: string;
}): Promise<VaultFileWireEntry | null> => {
  try {
    const { market } = new MarketService({
      userInfo: { userId, ...(workspaceId && { workspaceId }) },
    });
    const result = await market.creds.inject({
      keys: [key],
      sandbox: false,
      topicId,
      userId,
    });
    const file = result?.credentials?.files?.find((item) => item.key === key);
    if (!file || typeof file.content !== 'string' || typeof file.fileName !== 'string') {
      return null;
    }

    let bytes: Buffer;
    const maybeUrl = URL.parse(file.content);
    if (maybeUrl && maybeUrl.protocol === 'https:') {
      const response = await fetch(maybeUrl, {
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok || response.redirected) return null;
      const blob = await readBlobWithLimit(response, MAX_VAULT_FILE_BYTES);
      bytes = Buffer.from(await blob.arrayBuffer());
    } else {
      bytes = Buffer.from(file.content, 'utf8');
      if (bytes.byteLength > MAX_VAULT_FILE_BYTES) return null;
    }

    const entry: VaultFileWireEntry = {
      contentBase64: bytes.toString('base64'),
      ...(file.envName ? { envName: file.envName } : {}),
      fileName: file.fileName,
      key: file.key,
    };
    return isVaultFileWireEntry(entry) ? entry : null;
  } catch {
    return null;
  }
};
