import { CredsApiName, isCredsIdentifier } from '@lobechat/builtin-tool-creds';
import { LocalSystemApiName, LocalSystemIdentifier } from '@lobechat/builtin-tool-local-system';
import type { MessagePluginItem } from '@lobechat/types';
import { readChannelRun } from '@lobechat/types';
import { z } from 'zod';

/** This exact reference is presented for approval. Never resolve a key to a new id on reuse. */
export const credentialReference = z.strictObject({
  credentialId: z.number().int().positive(),
  deviceId: z.string().min(1).max(64),
  key: z.string().min(1).max(100),
  workspaceId: z.string().min(1).nullable(),
});

export type ManagedCredentialReference = z.infer<typeof credentialReference>;

export const approvedCredentialReferences = async (
  entries: { plugin: MessagePluginItem }[],
  userId: string,
  workspaceId: string | undefined,
  sourceOperationId: string | undefined,
  loadSourceMetadata: (id: string) => Promise<Record<string, unknown> | null | undefined>,
) => {
  const grants: ManagedCredentialReference[] = [];
  if (!sourceOperationId) return grants;
  let source: Promise<Record<string, unknown> | null | undefined> | undefined;
  for (const { plugin } of entries) {
    if (
      plugin.type !== 'builtin' ||
      plugin.userId !== userId ||
      plugin.intervention?.operationId !== sourceOperationId
    )
      continue;
    if (!isCredsIdentifier(plugin.identifier) && plugin.identifier !== LocalSystemIdentifier)
      continue;
    let args;
    try {
      args = JSON.parse(plugin.arguments ?? '');
    } catch {
      continue;
    }
    if (
      isCredsIdentifier(plugin.identifier) &&
      plugin.apiName === CredsApiName.authorizeDeviceCredential
    ) {
      const ref = credentialReference.safeParse(args);
      if (ref.success && ref.data.workspaceId === (workspaceId ?? null)) grants.push(ref.data);
    } else if (
      plugin.identifier === LocalSystemIdentifier &&
      plugin.apiName === LocalSystemApiName.runCommand &&
      typeof args?.credentialKey === 'string'
    ) {
      // Shell approval itself starts another operation. Carry only the exact
      // reference already authorized for this command, never across fresh turns.
      const metadata = await (source ??= loadSourceMetadata(sourceOperationId));
      const refs = credentialReference.array().safeParse(metadata?.managedCredentialApprovals);
      if (refs.success)
        grants.push(
          ...refs.data.filter(
            (ref) => ref.key === args.credentialKey && ref.workspaceId === (workspaceId ?? null),
          ),
        );
    }
  }
  return grants;
};

export const findApprovedCredential = (
  metadata: Record<string, unknown> | null | undefined,
  expected: { deviceId: string; key: string; workspaceId?: string },
) => {
  if (readChannelRun(metadata)?.requesterAuthored === false) return;
  const refs = credentialReference.array().safeParse(metadata?.managedCredentialApprovals);
  if (!refs.success) return;
  return refs.data.find(
    (ref) =>
      ref.deviceId === expected.deviceId &&
      ref.key === expected.key &&
      ref.workspaceId === (expected.workspaceId ?? null),
  );
};
