import { create } from '@bufbuild/protobuf';
import { getWorkingDirEffectivePath, isWorkingDirectorySelectionFixed } from '@lobechat/types';
import { TRPCError } from '@trpc/server';
import { and, eq, isNull, type SQL, sql } from 'drizzle-orm';

import { ProjectWorkingDirectoryModel } from '@/database/models/projectWorkingDirectory';
import { devices, topics } from '@/database/schemas';
import { notTrashed } from '@/database/utils/softDelete';
import { isLocalSandboxEnabled } from '@/helpers/executionTarget';
import {
  type Material,
  MaterialSchema,
  type ToolDefinition,
} from '@/server/modules/AgentLoop/proto/plan_pb';
import { resolveDeviceWorkingDirectoryConfig } from '@/server/services/aiAgent/resolveDeviceWorkingDirectory';

import { canonicalDeviceRoot, containsDevicePath } from './devicePaths';
import { deviceSkill } from './deviceSkill';
import type { PlanDeps, PlanInput, PlanTurn } from './plan';
import { type HostSources, version } from './sources';
import { revoked, sha256 } from './state';
import { grantableDeviceTool } from './workspaceDevice';

export const directoryFeature = 'device-directory.v1';
export type DeviceDirectory = NonNullable<HostSources['deviceDirectory']>;

/** The host retains this revision. Never ship enrollment details or a raw
 * directory listing to a model. Stop, title, usage and last-seen writes have
 * no effect on the selected root or the right to use it. */
export function directoryStamp(
  topicId: string | null,
  workspaceId: string | null | undefined,
  holder: string | SQL,
  target: string | SQL,
) {
  return sql<string | null>`(select jsonb_build_array(
     t.metadata->'boundDeviceId', t.metadata->'workingDirectory', t.metadata->'workingDirectoryConfig',
     t.metadata->'repos',t.project_id,t.project_working_directory_id,
     d.id,d.visibility,d.platform,d.default_cwd,
     (select jsonb_agg(jsonb_build_array(dir->'path',dir->'sessionPath',dir->'git'->'activeWorktree',dir->'workspaceScannedAt'))
       from jsonb_array_elements(coalesce(d.working_dirs,'[]'::jsonb)) dir),
     p.xmin::text, wd.xmin::text, ei.xmin::text, pe.xmin::text, e.xmin::text
   )::text
   from topics t
   join devices d on d.device_id=${target} and d.user_id=${holder}
     and d.workspace_id is not distinct from ${workspaceId ?? null}
   left join project_working_directories wd on wd.id=t.project_working_directory_id
   left join projects p on p.id=wd.project_id
   left join environment_instances ei on ei.device_id=wd.device_id and ei.working_directory=wd.path
   left join project_environments pe on pe.project_id=p.id and pe.environment_id=ei.environment_id
   left join environments e on e.id=pe.environment_id
   where t.id=${topicId} and t.workspace_id is not distinct from ${workspaceId ?? null}
     and t.deleted_at is null)`;
}

export async function bindDeviceDirectory(
  { db, userId, workspaceId }: Pick<PlanDeps, 'db' | 'userId' | 'workspaceId'>,
  agencyConfig: PlanInput['agentConfig']['agencyConfig'],
  turn: Pick<PlanTurn, 'topicId' | 'canUseDevice'>,
  tools: ToolDefinition[],
  materials: Material[],
  local: boolean,
  directories: ReadonlySet<string>,
  visitorUserId?: string,
): Promise<DeviceDirectory | undefined> {
  const fileTools = tools.filter((t) => grantableDeviceTool(t) || deviceSkill(t));
  if (!fileTools.length) return;
  if (!turn.canUseDevice) revoked();
  const { target: deviceId, deviceOwnerId } = fileTools[0];
  const ownerId = deviceOwnerId || userId;
  if (
    !deviceId ||
    fileTools.some((item) => item.target !== deviceId || item.deviceOwnerId !== deviceOwnerId)
  )
    revoked();
  const [binding] = await db
    .select({
      device: devices.deviceId,
      defaultCwd: devices.defaultCwd,
      platform: devices.platform,
      workingDirs: devices.workingDirs,
      topic: topics.metadata,
      project: topics.projectWorkingDirectoryId,
      stamp: directoryStamp(turn.topicId, workspaceId, ownerId, deviceId),
    })
    .from(topics)
    .innerJoin(
      devices,
      and(
        eq(devices.userId, ownerId),
        eq(devices.deviceId, deviceId),
        workspaceId ? eq(devices.workspaceId, workspaceId) : isNull(devices.workspaceId),
        ownerId === userId ? undefined : eq(devices.visibility, 'public'),
      ),
    )
    .where(
      and(
        eq(topics.id, turn.topicId),
        notTrashed(topics.isDeleted),
        visitorUserId ? eq(topics.senderId, visitorUserId) : isNull(topics.senderId),
        workspaceId
          ? eq(topics.workspaceId, workspaceId)
          : and(eq(topics.userId, userId), isNull(topics.workspaceId)),
      ),
    );
  if (!binding?.stamp || (!workspaceId && ownerId !== userId)) revoked();
  const directory = binding.project
    ? await new ProjectWorkingDirectoryModel(db, userId, workspaceId).resolveForTopic(turn.topicId)
    : undefined;
  if (binding.project && (!directory || directory.deviceId !== deviceId)) revoked();
  const topic = binding.topic;
  const config = resolveDeviceWorkingDirectoryConfig({
    deviceId,
    deviceDefaultCwd: binding.defaultCwd,
    devicePlatform: binding.platform,
    fixedToAgentDirectory: isWorkingDirectorySelectionFixed(agencyConfig),
    repos: topic?.repos,
    topicDeviceId: topic?.boundDeviceId,
    topicWorkingDirectory: topic?.workingDirectory,
    topicWorkingDirectoryConfig: topic?.workingDirectoryConfig,
    workingDirByDevice: agencyConfig?.workingDirByDevice,
  });
  const effective = getWorkingDirEffectivePath(config) ?? directory?.path;
  const path = effective ? canonicalDeviceRoot(effective) : undefined;
  const roots = directory
    ? [directory.path]
    : [
        binding.defaultCwd,
        ...(binding.workingDirs ?? []).flatMap((entry) => [
          entry.path,
          getWorkingDirEffectivePath(entry),
        ]),
      ];
  const registeredRoot = path
    ? roots
        .flatMap((root) =>
          root && containsDevicePath(root, path) ? [canonicalDeviceRoot(root)] : [],
        )
        .sort((a, b) => b.length - a.length)[0]
    : undefined;
  if (path && !registeredRoot) revoked();
  if (path && !directories.has(deviceId))
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'This device cannot enforce the working directory. Update the client and reconnect.',
    });
  const sandbox = local && isLocalSandboxEnabled(agencyConfig, 'local');
  const grant: DeviceDirectory = {
    deviceId,
    ownerId,
    path,
    registeredRoot,
    revision: sha256(binding.stamp),
    sandbox,
    sandboxNetwork: sandbox && agencyConfig?.localSandboxNetwork === true,
  };
  for (const tool of fileTools) {
    tool.version = version([tool.version, grant]);
  }
  // Cached workspace content has the trust level of user files. Bind it to
  // the selected root and never import a colleague's private scan.
  if (path && ownerId === userId) {
    const scan = binding.workingDirs?.find(
      (entry) =>
        entry.workspace &&
        entry.workspaceScannedAt &&
        getWorkingDirEffectivePath(entry) === path &&
        entry.path === path,
    );
    const instructions = scan?.workspace?.instructions ?? [];
    for (const [index, item] of instructions.slice(0, 16).entries()) {
      if (!item.content?.trim()) continue;
      const text = item.content.slice(0, 65536);
      const id = 'workspace:' + index;
      materials.push(
        create(MaterialSchema, {
          id,
          kind: 'workspace',
          origin: 'device:' + item.source,
          text,
          version: version([grant.revision, item.source, index, text]),
        }),
      );
    }
  }
  return grant;
}
