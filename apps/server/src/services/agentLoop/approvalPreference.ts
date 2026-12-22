import { UserInterventionConfigSchema } from '@lobechat/types';
import { eq, sql } from 'drizzle-orm';

import { userSettings } from '@/database/schemas';
import { PlanSchema } from '@/server/modules/AgentLoop/proto/plan_pb';

import { type Mutation, records } from './execution';
import { continuedIntervention, frozenIntervention } from './intervention';
import { decodeLaunch, type Launch } from './planProjection';
import { canonical, sourceClock } from './sources';
import { encode, type LockedTurn, revoked, sha256 } from './state';
import { assertStillAuthorized } from './transaction';

// A user who has only clicked "remember" may have an allow list but no
// approval mode in their settings. No mode change is implied by that write.
const preference = UserInterventionConfigSchema.extend({
  approvalMode: UserInterventionConfigSchema.shape.approvalMode.default('manual'),
});

function personalDecision(turn: LockedTurn, actorId: string) {
  const channel = turn.row.appContext?.channelBinding;
  return (
    turn.row.userId === actorId &&
    !turn.state.agentShare &&
    !turn.state.external &&
    !turn.state.child &&
    (!channel || (channel.executionUserId === actorId && channel.requesterId === actorId))
  );
}

// Apply a preference saved by the owner once, after an explicit approval.
// The approval itself never changes settings or refreshes a tool grant.
// A retry after Redis committed but before SQL acknowledged the decision
// cannot apply a different settings snapshot. Ordinary groups do no reads.
export async function inheritApprovalPreference(
  origin: LockedTurn,
  target: LockedTurn,
  actorId: string,
  resolutionId: string,
) {
  const { db, row, state } = target;
  if (
    state.phase === 'committed' ||
    !personalDecision(origin, actorId) ||
    !personalDecision(target, actorId)
  )
    return;
  if (!row.agentId) revoked();
  if (
    origin !== target &&
    (row.agentId !== origin.row.agentId ||
      row.workspaceId !== origin.row.workspaceId ||
      row.threadId !== origin.row.threadId ||
      row.topicId !== origin.row.topicId ||
      row.chatGroupId !== origin.row.chatGroupId ||
      state.branchId !== origin.state.branchId)
  )
    revoked();
  const store = records(db, row.id);
  const marker = 'intervention:' + resolutionId;
  if (await store.get('approval', marker)) return;
  await assertStillAuthorized(target);
  if (origin !== target) await assertStillAuthorized(origin);
  const launch = await store.get<Launch>('launch', 'plan');
  if (!launch) revoked();
  const { plan } = decodeLaunch(launch.data);
  const inherited = frozenIntervention(plan);
  if (inherited.approvalMode === 'auto-run' || inherited.approvalMode === 'headless') return;
  // Read both values in the same SQL snapshot. A change to user_settings
  // can also revoke tool access. Leave it for the normal grant checks.
  const [settings] = await db
    .select({
      clock: sourceClock(
        row.userId,
        row.agentId,
        row.workspaceId,
        undefined,
        row.chatGroupId,
        row.topicId,
      ),
      policy: sql<unknown>`${userSettings.tool}->'humanIntervention'`,
    })
    .from(userSettings)
    .where(eq(userSettings.id, actorId));
  const persisted =
    settings && sha256(settings.clock) === launch.data.sources?.snapshot
      ? preference.safeParse(settings.policy).data
      : undefined;
  const config = continuedIntervention(inherited, persisted);
  const changes: Mutation[] = [{ collection: 'approval', id: marker, data: true }];
  if (canonical(config) !== canonical(inherited)) {
    plan.interventionJson = JSON.stringify(config);
    const wire = encode(PlanSchema, plan);
    changes.push({
      collection: 'launch',
      id: 'plan',
      version: launch.version,
      data: { ...launch.data, plan: wire, digest: sha256(wire) },
    });
  }
  await store.mutate(changes);
}
