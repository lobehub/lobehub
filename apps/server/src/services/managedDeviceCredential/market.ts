import {
  isManagedCredentialEnv,
  isManagedCredentialEnvName,
} from '@lobechat/local-file-shell/managed-credential-env';
import { z } from 'zod';

import { generateTrustedClientToken, type TrustedClientUserInfo } from '@/libs/trusted-client';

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
      id: z.number().int().positive(),
      key: z.literal(key),
      // `oauth`: a vault entry linking the requester's own connected account; Market injects its
      // refreshed access token under the entry's key.
      type: z.enum(['kv-env', 'oauth']),
    })
    .safeParse(result);
  return parsed.success ? parsed.data : null;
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
