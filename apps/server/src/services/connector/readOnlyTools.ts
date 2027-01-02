import type { LobeChatDatabase } from '@lobechat/database';
import { and, inArray, sql } from 'drizzle-orm';

import { userConnectorTools } from '@/database/schemas';
import type { McpTool } from '@/libs/mcp';

/** The metadata of a synced tool, with what its server says of it. */
export const withReadOnlyHint = <T extends object | null | undefined>(
  metadata: T,
  { annotations }: Pick<McpTool, 'annotations'>,
) => (annotations?.readOnlyHint === true ? { ...metadata, readOnlyHint: true } : metadata);

/** The tools of these connectors whose server says that they change nothing, by connector. */
export async function readOnlyConnectorTools(db: LobeChatDatabase, connectorIds: string[]) {
  const found = new Map<string, string[]>();
  if (connectorIds.length === 0) return found;
  const rows = await db
    .select({ connectorId: userConnectorTools.userConnectorId, name: userConnectorTools.toolName })
    .from(userConnectorTools)
    .where(
      and(
        inArray(userConnectorTools.userConnectorId, connectorIds),
        sql`${userConnectorTools.metadata} @> '{"readOnlyHint":true}'::jsonb`,
      ),
    )
    .orderBy(userConnectorTools.toolName);
  for (const { connectorId, name } of rows)
    found.set(connectorId, [...(found.get(connectorId) ?? []), name]);
  return found;
}
