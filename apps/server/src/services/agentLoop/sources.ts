import { Code } from '@connectrpc/connect';
import { sql } from 'drizzle-orm';
import { z } from 'zod';

import { agentGrantStamp } from '@/database/models/agent/defaultHarness';
import { workspaceGrantStamp } from '@/database/models/agentTurn/authorization';
import { settingsGrantStamp, settingsInstructionStamp } from '@/database/models/userSettingsGrant';
import type { LobeChatDatabase } from '@/database/type';
import type { Plan } from '@/server/modules/AgentLoop/proto/plan_pb';
import { LlmExecutorSchema } from '@/server/routers/lambda/aiAgent/execSchemas';

import { LoopHostError } from './admissionError';
import { confirmGrants } from './execution/authorization';
import { sha256 } from './state';

const ids = z.array(z.string()).optional();
const target = z.enum(['auto', 'device', 'local', 'none', 'sandbox']);
const executionPlan = z.discriminatedUnion('kind', [
  z.object({ target, kind: z.literal('none') }),
  z.object({ target, kind: z.literal('sandbox') }),
  z.object({ target, kind: z.literal('device'), deviceId: z.string().min(1) }),
  z.object({ target, kind: z.literal('device-wakeable'), deviceId: z.string().min(1) }),
  z.object({
    target,
    kind: z.literal('device-unrouted'),
    reason: z.enum([
      'ambiguous-online-devices',
      'bound-device-offline',
      'no-bound-device',
      'no-online-device',
    ]),
  }),
]);
export const hostSources = z.object({
  followUpSettings: z
    .object({
      acceptsArtboardWorks: z.boolean().optional(),
      acceptsFileWorks: z.boolean().optional(),
      acceptsImageToolErrorCard: z.boolean().optional(),
      clientProtocol: z.union([z.literal(1), z.literal(2)]).optional(),
      llmExecutor: LlmExecutorSchema.optional(),
    })
    .optional(),
  activatedToolIds: ids,
  // Only selection identities survive. Never retain skill content, signed
  // archive URLs or the unfiltered discovery object in an admission record.
  activatedSkills: z
    .array(z.object({ name: z.string().min(1), id: z.string().optional() }))
    .optional(),
  executionPlan: executionPlan.optional(),
  projectId: z.string().min(1).optional(),
  additionalPluginIds: ids,
  delegation: z
    .object({
      mentions: z.array(z.string()),
      directory: z
        .object({ ids: z.array(z.string()), revision: z.string().length(64), shared: z.boolean() })
        .optional(),
    })
    .optional(),
  canUseChildren: z.boolean().optional(),
  canUseCode: z.boolean().optional(),
  canUseDeviceSkill: z.boolean().optional(),
  canUseDeviceMcp: z.boolean().optional(),
  canBindDirectory: z.boolean().optional(),
  deviceDirectory: z
    .object({
      deviceId: z.string().min(1),
      ownerId: z.string().min(1),
      path: z.string().min(1).optional(),
      registeredRoot: z.string().min(1).optional(),
      revision: z.string().length(64),
      sandbox: z.boolean(),
      sandboxNetwork: z.boolean(),
    })
    .optional(),
  documentReads: z
    .object({ ids: z.array(z.string().min(1)), revision: z.string().length(64) })
    .optional(),
  canUseSharedDevice: z.boolean().optional(),
  canUseDevice: z.boolean(),
  // The grants of a share, with those that follow the tools of its Agent.
  shareGrants: z
    .object({
      skillGrants: ids,
      toolGrants: z
        .array(z.object({ apis: z.array(z.string()).optional(), identifier: z.string() }))
        .optional(),
    })
    .optional(),
  deviceAccessReason: z.enum([
    'first-party',
    'bot-owner',
    'bot-personal-platform',
    'bot-trusted',
    'bot-channel-granted',
    'bot-channel-restricted',
    'bot-external-sender',
    'bot-owner-not-configured',
    'share-visitor',
    'share-visitor-granted',
  ]),
  historicalSkillCalls: z.boolean().optional(),
  inheritedSkillIds: ids,
  requireDevice: z.boolean().optional(),
  deviceId: z.string().optional(),
  disableLocalSystem: z.boolean().optional(),
  disableTools: z.boolean(),
  exclusivePluginIds: ids,
  fileIds: ids,
  isFixedDeviceTarget: z.boolean(),
  localDeviceId: z.string().optional(),
  projectedModel: z.tuple([z.string(), z.string()]).optional(),
  revision: z.string(),
  // Host-projected ids, after grants and discovery. Selected and inherited
  // ids are untrusted inputs when rebuilding this pool.
  runSkillIds: ids,
  selectedSkillIds: ids,
  selectedToolIds: ids,
  snapshot: z.string(),
  taskId: z.string().optional(),
  version: z.literal(1),
});
export type HostSources = z.infer<typeof hostSources>;

export class PlanChanged extends LoopHostError {
  constructor() {
    super('The authorized input plan changed.', Code.FailedPrecondition);
  }
}

/** Read only row-version counters under the operation's indexed scopes. An
 * update, deletion or binding replacement invalidates the frozen inputs. The
 * settings rows also hold unrelated preferences, so only their fields that
 * grant tools or shape instructions are included. A refresh reads the actual
 * records through their existing access services.
 * No credentials, message text or document bodies enter this projection. */
export function sourceClock(
  userId: string,
  agentId: string,
  workspaceId?: string | null,
  shareId?: string,
  groupId?: string | null,
  topicId?: string | null,
) {
  const tools = workspaceId
    ? sql`workspace_id=${workspaceId}`
    : sql`user_id=${userId} and workspace_id is null`;
  // Workspace agents can explicitly use the caller's own personal connectors.
  // Include only those personal grants, never a colleague's private ones.
  const connectors = workspaceId
    ? sql`(${tools} or (user_id=${userId} and workspace_id is null))`
    : tools;
  return sql<string>`jsonb_build_object('grants', jsonb_build_array(
    ${workspaceId ? sql`${workspaceGrantStamp(userId, agentId, workspaceId, groupId, topicId)},` : sql``}
    (select ${agentGrantStamp(sql`a`)} from agents a
     where a.id=${agentId}),
    ${settingsGrantStamp(userId, workspaceId)},
    coalesce((select jsonb_build_array(preference->'agentDeviceOverrides'->${agentId}::text,
      preference->'agentModeOverrides'->${agentId}::text,preference->'agentModelOverrides'->${agentId}::text)
      from workspace_user_settings where workspace_id=${workspaceId ?? null} and user_id=${userId}),
      '[null,null,null]'::jsonb),
    (select xmin::text from agent_shares where id=${shareId ?? null}),
    (select jsonb_build_array(count(*),sum(a.xmin::text::bigint),sum(k.xmin::text::bigint)) from agents_knowledge_bases a
      join knowledge_bases k on k.id=a.knowledge_base_id where a.agent_id=${agentId}),
    (select jsonb_build_array(count(*),sum(a.xmin::text::bigint),sum(f.xmin::text::bigint),sum(d.xmin::text::bigint)) from agents_files a
      join files f on f.id=a.file_id left join documents d on d.file_id=f.id where a.agent_id=${agentId}),
    (select jsonb_build_array(count(*),sum(a.xmin::text::bigint),sum(s.xmin::text::bigint)) from agent_skill_bindings a
      join agent_skills s on s.id=a.skill_id where a.agent_id=${agentId}),
    (select jsonb_build_array(count(*),sum(xmin::text::bigint)) from agent_skills where ${tools}),
    (select jsonb_build_array(count(*),sum(xmin::text::bigint)) from user_connectors where ${connectors}),
    (select jsonb_build_array(count(*),sum(xmin::text::bigint)) from user_connector_tools where ${connectors}),
    (select jsonb_build_array(count(*),sum(xmin::text::bigint)) from user_installed_plugins where user_id=${userId})
  )::text, 'instructions', jsonb_build_array(
    (select slug from workspaces where id=${workspaceId ?? null}),
    ${settingsInstructionStamp(userId)},
    (select jsonb_build_array(count(*),sum(xmin::text::bigint)) from user_memory_persona_documents where user_id=${userId}),
    (select jsonb_build_array(count(*),sum(a.xmin::text::bigint),sum(d.xmin::text::bigint)) from agent_documents a
      join documents d on d.id=a.document_id where a.agent_id=${agentId})
  ))::text`;
}

/** A tool can be uninstalled, rebound, or regain the same visible schema
 * between two observations. Bind its grant to the authority's row versions
 * as well as its definition. Instruction-only edits recompile the prefix
 * independently. Keep aggregate counters as text to avoid JS rounding. */
export function bindToolGrants(tools: Plan['tools'], clock: string) {
  if (!tools.length) return;
  const grants = sha256(JSON.parse(clock).grants);
  for (const tool of tools) tool.version = version([tool.version, grants]);
}

/** Canonicalize object keys only. Arrays encode protocol and prompt order. */
export function canonical(value: unknown): string {
  return (
    JSON.stringify(value, (_, item) => {
      if (typeof item === 'bigint') return item.toString();
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
      return Object.fromEntries(
        Object.keys(item)
          .sort()
          .map((key) => [key, item[key]]),
      );
    }) ?? ''
  );
}

export const version = (value: unknown) =>
  BigInt('0x' + sha256(canonical(value)).slice(0, 12)) || 1n;

/** Any change that recompiles a plan has to show in its versions. */
export const policyVersion = (snapshot: string, reads: HostSources['documentReads']) =>
  version(reads ? [snapshot, reads.revision] : snapshot);

type Change = {
  source: 'tool' | 'material';
  op: 'add' | 'remove' | 'replace';
  key: string;
  version: string;
};

function definitions(source: Change['source'], plan?: Plan) {
  const result = new Map<string, string>();
  if (!plan) return result;
  if (source === 'tool') {
    for (const tool of plan.tools)
      result.set(canonical([tool.target, tool.namespace, tool.apiName]), tool.version.toString());
  } else {
    for (const item of plan.materials) result.set(item.id, item.version.toString());
  }
  return result;
}

export async function recordPlanChange(
  db: LobeChatDatabase,
  turnId: string,
  plan: Plan,
  sources: HostSources,
  anchor: number,
  previous?: Plan,
) {
  const changes: Change[] = [];
  for (const source of ['tool', 'material'] as const) {
    const before = definitions(source, previous);
    const after = definitions(source, plan);
    for (const [key, hash] of before)
      if (!after.has(key)) changes.push({ key, source, op: 'remove', version: hash });
    for (const [key, hash] of after) {
      if (before.get(key) === hash) continue;
      changes.push({ key, source, op: before.has(key) ? 'replace' : 'add', version: hash });
    }
  }
  const previousRevision = sources.revision || undefined;
  const policyVersion = String(plan.versions?.policy ?? 0n);
  sources.revision = sha256(canonical({ previousRevision, anchor, policyVersion, changes }));
  await confirmGrants(db, turnId, {
    anchor,
    revision: sources.revision,
    previousRevision,
    policyVersion,
    changes,
  });
}
