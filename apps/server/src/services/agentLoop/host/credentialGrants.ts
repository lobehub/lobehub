import { CredsIdentifier } from '@lobechat/builtin-tool-creds';
import { LocalSystemIdentifier } from '@lobechat/builtin-tool-local-system';
import { and, eq, sql } from 'drizzle-orm';

import { AgentOperationModel } from '@/database/models/agentOperation';
import { messagePlugins, messages } from '@/database/schemas';
import type { LobeChatDatabase } from '@/database/type';
import type { ExecuteToolRequest } from '@/server/modules/AgentLoop/proto/host_pb';
import { approvedCredentialReferences } from '@/server/services/managedDeviceCredential/approval';

import type { HostOperation } from './operation';

/**
 * Lets the turn use the saved credentials a person approved on a card. The
 * previous engine started an operation for each decision, with the grants of that
 * decision only, so they replace the earlier ones here as well.
 */
export async function renewCredentialGrants(
  db: LobeChatDatabase,
  { id, metadata, topicId, userId, workspaceId }: HostOperation,
  { identifier, toolMessageId }: Pick<ExecuteToolRequest, 'identifier' | 'toolMessageId'>,
) {
  const held = metadata?.managedCredentialApprovals;
  const mayUse = identifier === CredsIdentifier || identifier === LocalSystemIdentifier;
  if (!topicId || !toolMessageId || (!mayUse && !(Array.isArray(held) && held.length))) return;

  const approved = and(
    eq(messages.topicId, topicId),
    sql`${messagePlugins.intervention}->>'operationId'=${id}`,
    sql`${messagePlugins.intervention}->>'status'='approved'`,
  );
  const [own] = await db
    .select({
      decision: sql<string | null>`${messagePlugins.intervention}->>'resolutionRequestId'`,
    })
    .from(messagePlugins)
    .innerJoin(messages, eq(messages.id, messagePlugins.id))
    .where(and(approved, eq(messagePlugins.id, toolMessageId)));
  if (!own?.decision || metadata?.managedCredentialDecision === own.decision) return;
  const entries = await db
    .select({ plugin: messagePlugins })
    .from(messagePlugins)
    .innerJoin(messages, eq(messages.id, messagePlugins.id))
    .where(
      and(approved, sql`${messagePlugins.intervention}->>'resolutionRequestId'=${own.decision}`),
    );
  const workspace = workspaceId ?? undefined;
  const grants = await approvedCredentialReferences(
    entries as Parameters<typeof approvedCredentialReferences>[0],
    userId,
    workspace,
    id,
    async () => metadata,
  );
  await new AgentOperationModel(db, userId, workspace).mergeMetadata(id, {
    managedCredentialApprovals: grants,
    managedCredentialDecision: own.decision,
  });
}
