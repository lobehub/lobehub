import { and, eq, sql } from 'drizzle-orm';
import { QueryBuilder } from 'drizzle-orm/pg-core';

import { asyncTasks as tasks } from '../../schemas/asyncTask';
import type { LobeChatDatabase } from '../../type';
import { field, integerField, jsonField, taskData, taskId, taskTypes } from './tasks';

/** The original accepted input owns the execution parameters. They are never
 * loaded from the progress row, shared with clients or included in command RPC. */
export const startInput = (turnId: string) =>
  and(
    eq(tasks.parentId, taskId('launch', turnId)),
    // The launch parent key is the lookup. The other columns are guards.
    // A rare task type or a new tenant may be absent from planner statistics.
    sql`${tasks.type} is not distinct from ${taskTypes.input} and ${tasks.inferenceId} is not distinct from ${turnId}`,
    sql`${taskData}->>'kind'='start' and ${taskData}->>'seq'='1'`,
  );
export const launchData = {
  digest: sql<string>`${taskData}->>'planDigest'`,
  hostContext: sql<string | null>`${taskData}->>'hostContext'`,
  hostSources: sql<unknown>`${taskData}->'sources'`,
  rebuild: sql<string>`${taskData}->>'rebuild'`,
  plan: sql<string>`${taskData}->>'plan'`,
  stamp: sql<string>`xmin::text || '/' || ctid::text`,
};

export type GrantChange = {
  source: 'tool' | 'material';
  op: 'add' | 'remove' | 'replace';
  key: string;
  version: string;
};
type Authorization = {
  anchor: number;
  revision: string;
  previousRevision?: string;
  policyVersion: string;
  changes: GrantChange[];
};

/** An authorization receipt is immutable. Store the changed grants and
 * hashes only, not a second document, tool catalog or execution plan. */
export async function confirmGrants(db: LobeChatDatabase, turnId: string, delta: Authorization) {
  const key = taskId('authorize', turnId, delta.revision);
  const inserted =
    await db.execute(sql`insert into async_tasks(id,user_id,workspace_id,type,status,inference_id,metadata)
    select ${key}::uuid,user_id,workspace_id,${taskTypes.approval},'confirmed',id,${JSON.stringify(delta)}::jsonb
    from agent_operations where id=${turnId} returning id`);
  if (inserted.rows.length !== 1) throw new Error('Operation missing while confirming grants');
}

export const grantReceipts = new QueryBuilder()
  .select({
    turnId: sql<string>`${tasks.inferenceId}`.as('grant_turn'),
    revision: field<string>('revision'),
    previousRevision: field<string | null>('previousRevision'),
    anchor: integerField('anchor'),
    policyVersion: field<string>('policyVersion'),
    changes: jsonField<GrantChange[]>('changes'),
  })
  .from(tasks)
  .where(eq(tasks.type, taskTypes.approval))
  .as('grants');

/** Use the same audience as the workspace execution guard. The stamp is part
 * of tool versions. Restoring a grant with identical contents must not revive
 * an earlier approval. Unrelated collaborators are outside this scope. */
export function workspaceGrantStamp(
  userId: string,
  agentId: string,
  workspaceId: string,
  groupId?: string | null,
  topicId?: string | null,
) {
  return sql`(with targets as (
    select ${agentId}::text as id
    union select agent_id from topics where id=${topicId ?? null} and workspace_id=${workspaceId} and agent_id is not null
  ), parents as (
    select ga.chat_group_id as id, ga.xmin::text as revision
    from chat_groups_agents ga join agents a on ga.agent_id=a.id
    where ga.workspace_id=${workspaceId} and ga.agent_id in(select id from targets) and a.virtual
    union all select ${groupId ?? null}::text,null where ${groupId ?? null}::text is not null
  )
  select jsonb_build_array(
    (select jsonb_build_array(m.xmin::text,m.role,w.primary_owner_id=${userId})
      from workspace_members m join workspaces w on m.workspace_id=w.id
      where m.workspace_id=${workspaceId} and m.user_id=${userId} and m.deleted_at is null),
    (select jsonb_agg(jsonb_build_array(p.id,p.revision,g.xmin::text) order by p.id,p.revision)
      from parents p left join chat_groups g on g.id=p.id and g.workspace_id=${workspaceId}),
    (select jsonb_agg(jsonb_build_array(acl.id,acl.xmin::text) order by acl.id)
      from resource_permissions acl where acl.workspace_id=${workspaceId}
        and (acl.user_id is null or acl.user_id=${userId})
        and ((acl.resource_type='agent' and acl.resource_id in(select id from targets))
          or (acl.resource_type='agentGroup' and acl.resource_id in(select id from parents)))),
    (select jsonb_build_array(count(*),sum(u.xmin::text::bigint),sum(r.xmin::text::bigint),
       sum(rp.xmin::text::bigint),sum(p.xmin::text::bigint))
      from rbac_user_roles u join rbac_roles r on u.role_id=r.id
      join rbac_role_permissions rp on r.id=rp.role_id
      join rbac_permissions p on p.id=rp.permission_id
      where u.user_id=${userId} and u.workspace_id is null and r.is_active and p.is_active
        and (u.expires_at is null or u.expires_at>now()))
  ))`;
}
