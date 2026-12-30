import {
  type ProjectToolEnvironment,
  type ProjectToolPersonalDevice,
  type ProjectToolRunner,
  type ProjectToolService,
  SANDBOX_RUNNER_ID,
} from '@lobechat/builtin-tool-project';
import { applyEnvironmentEdit } from '@lobechat/builtin-tool-project/executionRuntime';
import { RBAC_PERMISSIONS } from '@lobechat/const/rbac';
import type { LobeChatDatabase } from '@lobechat/database';

import { ProjectWorkingDirectoryModel } from '@/database/models/projectWorkingDirectory';
import { RbacModel } from '@/database/models/rbac';
import { TopicModel } from '@/database/models/topic';
import { ProjectDirectoryRepository } from '@/database/repositories/projectDirectory';
import { ProjectEnvironmentRepository } from '@/database/repositories/projectEnvironment';
import { configurationSchema } from '@/server/routers/lambda/_schema/environment';
import { describeProjectEnvironment } from '@/server/services/aiAgent/pipeline/projectRunners';
import { deviceGateway } from '@/server/services/deviceGateway';
import { getRunSelectableDevices } from '@/server/services/deviceGateway/scopedDevices';

interface ProjectToolScope {
  projectId: string;
  topicId?: string;
  userId: string;
  workspaceId?: string;
}

const describeEnvironment = (
  configuration: Parameters<typeof describeProjectEnvironment>[0],
): ProjectToolEnvironment => {
  const environment = describeProjectEnvironment(configuration);
  return { ...environment, envNames: environment.envNames ?? [] };
};

type DirectoryRow = Awaited<ReturnType<ProjectWorkingDirectoryModel['list']>>[number];

type TopicRow = NonNullable<Awaited<ReturnType<TopicModel['findById']>>>;

/**
 * A project conversation `switchToPersonalDevice` moved: no project folder,
 * yet pinned to a device and folder of its own.
 */
const isOnPersonalDevice = (topic: TopicRow) =>
  !topic.projectWorkingDirectoryId &&
  topic.metadata?.deviceBindingPinned === true &&
  !!topic.metadata.boundDeviceId &&
  !!topic.metadata.workingDirectory;

/**
 * The project tool's data access: the same models, repositories and device
 * checks the project settings use, scoped to the run's project. Writes go
 * through the repositories' own manage-permission checks.
 */
export const createProjectToolService = (
  db: LobeChatDatabase,
  { projectId, topicId, userId, workspaceId }: ProjectToolScope,
): ProjectToolService => {
  const directoryModel = new ProjectWorkingDirectoryModel(db, userId, workspaceId);
  const directoryRepo = new ProjectDirectoryRepository(db, userId, workspaceId);
  const environmentRepo = new ProjectEnvironmentRepository(db, userId, workspaceId);

  /**
   * The settings mutations sit behind `withScopedPermission('agent:update')`,
   * and the repositories' manage check relies on that gate (a readable public
   * project counts as manageable). A tool call reaches the repositories
   * without the router, so it checks the same permission itself: a workspace
   * viewer who may chat and approve a call still cannot change the project.
   */
  const assertCanChange = async () => {
    if (!workspaceId) return;
    const allowed = await new RbacModel(db, userId).hasAnyPermission(
      [RBAC_PERMISSIONS.AGENT_UPDATE_ALL, RBAC_PERMISSIONS.AGENT_UPDATE_OWNER],
      { workspaceId },
    );
    if (!allowed) throw new Error('You do not have permission to change this project');
  };

  /**
   * The devices this conversation may use: the project's pool (workspace
   * devices in a workspace project) plus, in a workspace, the caller's own
   * personal devices, which are marked `personal`. A personal device is never
   * a project runner — the project and its other members cannot reach it —
   * so it is only a `switchToPersonalDevice` target.
   */
  const readDevices = async () =>
    (await getRunSelectableDevices(db, userId, workspaceId).catch(() => [])).map((device) => ({
      ...device,
      personal: !!workspaceId && device.scope === 'personal',
    }));

  /** Moves a conversation, like the conversation header does. */
  const assertCanMoveTopic = async () => {
    if (!topicId) throw new Error('Moving works only inside a conversation');
    if (!workspaceId) return;
    const allowed = await new RbacModel(db, userId).hasAnyPermission(
      [RBAC_PERMISSIONS.TOPIC_UPDATE_ALL, RBAC_PERMISSIONS.TOPIC_UPDATE_OWNER],
      { workspaceId },
    );
    if (!allowed) throw new Error('You do not have permission to move this conversation');
  };

  const readRunners = async (): Promise<ProjectToolRunner[]> => {
    const [directories, order, presence, topic] = await Promise.all([
      directoryModel.list(projectId),
      directoryRepo.executionOrder(projectId),
      deviceGateway.queryDeviceList(userId, workspaceId).catch(() => undefined),
      topicId ? new TopicModel(db, userId, workspaceId).findById(topicId) : undefined,
    ]);
    const online = presence
      ? new Set(presence.filter((device) => device.online).map((device) => device.deviceId))
      : undefined;
    // A project conversation without a folder runs in the cloud sandbox,
    // unless it was moved to a personal device (`readPersonalDevice`).
    const currentId =
      topic?.projectId === projectId
        ? (topic.projectWorkingDirectoryId ??
          (isOnPersonalDevice(topic) ? undefined : SANDBOX_RUNNER_ID))
        : undefined;
    const pendingId =
      topic?.projectId === projectId ? topic.metadata?.pendingProjectWorkingDirectoryId : undefined;
    const toRunner = (directory: DirectoryRow): ProjectToolRunner => ({
      current: currentId === directory.id || undefined,
      pending: pendingId === directory.id || undefined,
      deviceId: directory.deviceId,
      deviceName: directory.deviceName,
      id: directory.id,
      kind: 'device',
      online: online && directory.deviceId ? online.has(directory.deviceId) : undefined,
      path: directory.path,
      platform: directory.platform,
      runnable: !!directory.runnable,
    });
    // Same order as the settings list: by stored place, a folder before the
    // sandbox on a tie, folders among themselves as listed.
    return [
      ...directories.map((directory, index) => ({
        index,
        runner: toRunner(directory),
        sortOrder: directory.sortOrder ?? 0,
      })),
      {
        index: Number.MAX_SAFE_INTEGER,
        runner: {
          current: currentId === SANDBOX_RUNNER_ID || undefined,
          id: SANDBOX_RUNNER_ID,
          kind: 'sandbox',
        } as ProjectToolRunner,
        sortOrder: order.sandbox,
      },
    ]
      .sort((a, b) => a.sortOrder - b.sortOrder || a.index - b.index)
      .map(({ runner }) => runner);
  };

  return {
    addRunner: async ({ deviceId, path }) => {
      await assertCanChange();
      // The project and its other members cannot reach a personal device.
      if (workspaceId && (await readDevices()).some((d) => d.deviceId === deviceId && d.personal))
        throw new Error(
          "That is the user's personal device, not shared into this workspace, so it cannot be a project runner. Use switchToPersonalDevice to move only this conversation there.",
        );
      // Same gate as the settings dialog: a definite "not there" is refused;
      // an unreachable device cannot be checked and stays addable.
      const stat = await deviceGateway.statPath({ deviceId, path, userId, workspaceId });
      if (stat && (!stat.exists || !stat.isDirectory))
        throw new Error(`${path} does not exist on this device or is not a folder`);
      const bound = await directoryRepo.bind({
        deviceId,
        name: path.split(/[\\/]/).findLast(Boolean) || path,
        path,
        projectId,
      });
      return (
        (await readRunners()).find((runner) => runner.id === bound.id) ?? {
          deviceId,
          id: bound.id,
          kind: 'device',
          path,
        }
      );
    },

    getEnvironment: async () =>
      describeEnvironment((await environmentRepo.get(projectId)).configuration),

    listRunners: async () => {
      const [runners, devices, topic] = await Promise.all([
        readRunners(),
        readDevices(),
        topicId ? new TopicModel(db, userId, workspaceId).findById(topicId) : undefined,
      ]);
      const deviceName = (deviceId: string) => {
        const device = devices.find((item) => item.deviceId === deviceId);
        return device ? device.friendlyName || device.hostname || device.deviceId : undefined;
      };
      const presence = (deviceId: string) =>
        devices.find((item) => item.deviceId === deviceId)?.online;
      let personalDevice: ProjectToolPersonalDevice | undefined;
      if (topic?.projectId === projectId) {
        const pending = topic.metadata?.pendingPersonalDeviceMove;
        if (pending)
          personalDevice = {
            deviceId: pending.deviceId,
            deviceName: deviceName(pending.deviceId),
            online: presence(pending.deviceId),
            path: pending.path,
            pending: true,
          };
        else if (isOnPersonalDevice(topic))
          personalDevice = {
            current: true,
            deviceId: topic.metadata!.boundDeviceId!,
            deviceName: deviceName(topic.metadata!.boundDeviceId!),
            online: presence(topic.metadata!.boundDeviceId!),
            path: topic.metadata!.workingDirectory!,
          };
      }
      return {
        devices: devices.map((device) => ({
          deviceId: device.deviceId,
          name: device.friendlyName || device.hostname || device.deviceId,
          online: device.online,
          ownedByCaller: device.ownedByCaller,
          ownerName: device.ownerName,
          ...(device.personal && { personal: true }),
          platform: device.platform,
        })),
        personalDevice,
        runners,
      };
    },

    removeRunner: async ({ runnerId }) => {
      await assertCanChange();
      await directoryRepo.remove(projectId, runnerId);
    },

    reorderRunners: async ({ runnerIds }) => {
      await assertCanChange();
      await directoryRepo.reorderExecutionEnvironments(projectId, runnerIds);
      return readRunners();
    },

    switchRunner: async ({ runnerId }) => {
      // Same permission as moving a conversation from its header.
      await assertCanMoveTopic();
      const directory = await directoryModel.resolve(runnerId, projectId);
      // Same reachability gate as moving from the header: the next turn drops
      // the session on the current device, so a folder the target device
      // cannot see is refused now, while the current binding still holds.
      const stat = await deviceGateway.statPath({
        deviceId: directory.deviceId,
        path: directory.path,
        userId,
        workspaceId,
      });
      if (!stat?.exists || !stat.isDirectory)
        throw new Error('That device is offline or the folder is not available on it');
      await directoryRepo.requestTopicMove(topicId!, directory.id);
      return readRunners();
    },

    switchToPersonalDevice: async ({ deviceId, path }) => {
      await assertCanMoveTopic();
      // Only the caller's own personal device: a colleague's machine, or a
      // workspace device, is a project runner (`switchRunner`), never this.
      const device = (await readDevices()).find((item) => item.deviceId === deviceId);
      if (!device || device.scope !== 'personal' || device.ownedByCaller === false)
        throw new Error(
          "That device is not one of the user's own personal devices; use switchRunner for a project runner",
        );
      if (!device.online) throw new Error('That device is offline');
      // Addressed through the caller's personal pool, not the workspace's.
      const stat = await deviceGateway.statPath({ deviceId, path, userId });
      if (!stat?.exists || !stat.isDirectory)
        throw new Error(`${path} does not exist on this device or is not a folder`);
      await directoryRepo.requestTopicPersonalDeviceMove(topicId!, { deviceId, path });
      return {
        deviceId,
        deviceName: device.friendlyName || device.hostname || deviceId,
        online: true,
        path,
        pending: true,
      };
    },

    updateEnvironment: async (edit) => {
      await assertCanChange();
      const { configuration } = await environmentRepo.get(projectId);
      const edited = applyEnvironmentEdit(configuration ?? {}, edit);
      // Validated as the settings form's edit is: only https github.com repositories.
      const parsed = configurationSchema.safeParse(edited);
      if (!parsed.success)
        throw new Error(
          `Invalid environment: ${parsed.error.issues.map((issue) => issue.message).join('; ')}`,
        );
      // The schema only knows the fields this API edits and strips the rest
      // (`requirements`), so a partial edit keeps whatever it did not touch.
      const updated = await environmentRepo.update(projectId, {
        configuration: { ...edited, ...parsed.data },
      });
      return describeEnvironment(updated.configuration);
    },
  };
};
