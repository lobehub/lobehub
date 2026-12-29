import type { DeviceClient, DeviceLoad, TopicHandDevice } from '@lobechat/types';
import { isHiddenBrainDevice } from '@lobechat/types';
import debug from 'debug';

import type { WorkspaceRole } from '@/business/server/trpc-middlewares/workspaceAuth';
import { DeviceModel } from '@/database/models/device';
import { ProjectWorkingDirectoryModel } from '@/database/models/projectWorkingDirectory';
import { WorkspaceMemberModel } from '@/database/models/workspaceMember';
import { getServerFeatureFlagsStateFromRuntimeConfig } from '@/server/featureFlags';
import { assertDeviceOperable, isDeviceExecAllowed } from '@/server/routers/lambda/device/guards';
import { deviceGateway } from '@/server/services/deviceGateway';
import { readDeviceLoads } from '@/server/services/deviceLoad';

import type { ExecRunContext } from '../../types';
import { checkBrainExecSupport } from '../shareHeteroGate';
import { recordHeteroDeviceRoute } from './deviceRoute';
import type { PreparedHeteroRun } from './prepare';
import type { HeteroDispatchDeps, HeteroDispatchInput, HeteroRun } from './types';

const log = debug('lobe-server:ai-agent-service');

type DeviceRow = NonNullable<Awaited<ReturnType<DeviceModel['findWorkspaceDeviceById']>>>;

/** The machine a run's commands execute on while its agent process stays on its own device. */
export interface RunHand {
  /** Connections of the agent's device that can start such a run; unset when it did not answer. */
  brainClientKinds?: DeviceClient[];
  device: DeviceRow;
  /** Picked for this run, rather than kept from an earlier turn. */
  picked: boolean;
  target: TopicHandDevice;
}

export interface RunPlacement {
  hand?: RunHand;
  /** How loaded the agent's own device is, when this run executes there. */
  load?: DeviceLoad;
}

/** Who the run belongs to: all that choosing a machine for it needs. */
export type RunScope = Pick<HeteroDispatchDeps, 'db' | 'userId' | 'workspaceId'>;

/** A flag that cannot be read keeps every run on its own device. */
export const isDeviceLoadRoutingEnabled = async (userId: string): Promise<boolean> => {
  const flags = await getServerFeatureFlagsStateFromRuntimeConfig(userId).catch(() => undefined);
  return flags?.enableDeviceLoadRouting === true;
};

/**
 * One machine can be enrolled twice, as a personal and as a workspace device,
 * with an id for each. Moving work to its other id would move nothing.
 */
const isSameMachine = (a: DeviceRow, b: DeviceRow | null | undefined) =>
  !!b &&
  (a.deviceId === b.deviceId ||
    a.sharedFromDeviceId === b.deviceId ||
    b.sharedFromDeviceId === a.deviceId ||
    (!!a.hostname && a.hostname === b.hostname));

/** Lightest first: what matters is room left, so runs count against each machine's own cap. */
const byRoom = (a: DeviceLoad, b: DeviceLoad) =>
  a.runs / (a.cap ?? 1) - b.runs / (b.cap ?? 1) || (a.loadPercent ?? 0) - (b.loadPercent ?? 0);

/**
 * The device row, when this requester's agent may run commands on it: the same
 * rule `lh device exec` is held to, so no run is sent to a machine that then
 * refuses every command.
 */
const findExecutableDevice = async (
  deps: RunScope,
  deviceId: string,
  operationId?: string,
): Promise<DeviceRow | undefined> => {
  const { db, userId, workspaceId } = deps;
  const deviceModel = new DeviceModel(db, userId, workspaceId);
  if (!workspaceId) {
    const row = await deviceModel.findPersonalByDeviceId(deviceId);
    return row && !isHiddenBrainDevice(row) ? row : undefined;
  }
  const member = await new WorkspaceMemberModel(db, userId).getMember(workspaceId, userId);
  const ctx = {
    deviceModel,
    // An exec grant may be limited to one conversation; this names the run asking.
    ...(operationId && { oidcAuth: { operation_id: operationId } }),
    serverDB: db,
    userId,
    workspaceId,
    workspaceRole: member?.role as WorkspaceRole | undefined,
  };
  try {
    const row = await assertDeviceOperable(ctx, deviceId, 'run commands');
    return row && (await isDeviceExecAllowed(ctx, deviceId)) ? row : undefined;
  } catch {
    return undefined;
  }
};

interface BrainDevice {
  /** Its registry row, to recognise the same machine under another id. */
  brain?: DeviceRow | null;
  brainDeviceId: string;
  brainWorkspaceId?: string;
}

const readBrainSupport = ({ userId }: RunScope, { brainDeviceId, brainWorkspaceId }: BrainDevice) =>
  checkBrainExecSupport((clientKinds) =>
    deviceGateway.readDeviceSystemInfo(userId, brainDeviceId, brainWorkspaceId, { clientKinds }),
  );

/**
 * The idle machine with the most room a new run could work on instead of its
 * own device. Only the project's own runners: whoever set the project up put its
 * code there and chose to run it there. Undefined also when the device's app is
 * too old to split a run.
 */
export const findRunHand = async (
  deps: RunScope,
  params: BrainDevice & { operationId?: string; projectId: string },
): Promise<(Omit<RunHand, 'picked'> & { load: DeviceLoad }) | undefined> => {
  const { brain, brainDeviceId, operationId, projectId } = params;
  const { db, userId, workspaceId } = deps;
  const support = await readBrainSupport(deps, params);
  if (support.kind !== 'supported') return;
  const [directories, connected] = await Promise.all([
    new ProjectWorkingDirectoryModel(db, userId, workspaceId).list(projectId),
    deviceGateway.queryDeviceList(userId, workspaceId),
  ]);
  const online = new Set(connected.filter((item) => item.online).map((item) => item.deviceId));
  // The list is in the project's own order, so a device's first folder is its preferred one.
  const folders = new Map<string, string>();
  for (const { deviceId, path, runnable } of directories) {
    if (runnable && deviceId !== brainDeviceId && online.has(deviceId) && !folders.has(deviceId))
      folders.set(deviceId, path);
  }
  if (folders.size === 0) return;

  const loads = await readDeviceLoads(
    db,
    { userId, workspaceId },
    [...folders.keys()].map((deviceId) => ({ deviceId, workspaceId })),
  );
  const idle = [...loads.values()].filter((load) => load.state === 'idle').sort(byRoom);
  for (const load of idle) {
    const { deviceId } = load;
    const device = await findExecutableDevice(deps, deviceId, operationId);
    if (!device || isSameMachine(device, brain)) continue;
    return {
      brainClientKinds: support.clientKinds,
      device,
      load,
      target: {
        brainDeviceId,
        deviceId,
        ...(workspaceId ? { deviceWorkspaceId: workspaceId } : {}),
        path: folders.get(deviceId)!,
      },
    };
  }
};

/**
 * Decide which machine a device run's commands execute on.
 *
 * The agent process always starts on its own device: its login, its session and
 * its Stop live there. When that machine is at its run cap or overloaded, a NEW
 * conversation of a project works on an idle runner of that project instead,
 * through `lh device exec`; its later turns stay there, where its worktree is.
 * A conversation that already ran on its device is never moved, and neither is
 * one whose device was chosen for it by hand.
 *
 * Never throws and never blocks a run: anything it cannot establish leaves the
 * run on its own device.
 */
export const resolveRunPlacement = async (
  deps: HeteroDispatchDeps,
  run: HeteroRun,
  params: {
    appContext: ExecRunContext['appContext'];
    brain: DeviceRow | null | undefined;
    brainDeviceId: string;
    brainWorkspaceId?: string;
    heteroType: HeteroDispatchInput['heteroType'];
    prepared: PreparedHeteroRun;
  },
): Promise<RunPlacement> => {
  const { appContext, brain, brainDeviceId, brainWorkspaceId, heteroType, prepared } = params;
  const { bareRuntime, conversationHistory, heteroParams, resumeSessionId, topic } = prepared;
  // A visitor's run is fenced to the owner's device, and a caller that brings its own
  // tools (or no prompt of ours) has nobody to tell that its files are elsewhere.
  if (
    deps.includeShareVisitor ||
    bareRuntime ||
    heteroParams.callerTools?.length ||
    heteroParams.builtinTools === 'none'
  )
    return {};

  try {
    if (!(await isDeviceLoadRoutingEnabled(deps.userId))) return {};

    const kept = topic?.metadata?.handDevice;
    if (kept?.brainDeviceId === brainDeviceId) {
      const [device, support] = await Promise.all([
        findExecutableDevice(deps, kept.deviceId, run.operationId),
        readBrainSupport(deps, params),
      ]);
      // Its files and native session are over there: an agent device that merely did not
      // answer the probe must not restart the conversation in the wrong place.
      if (device && support.kind !== 'outdated')
        return {
          hand: {
            brainClientKinds: support.kind === 'supported' ? support.clientKinds : undefined,
            device,
            picked: false,
            target: kept,
          },
        };
    }
    if (kept) await deps.topicModel.updateMetadata(run.topicId, { handDevice: undefined });

    // Recorded before the count, so runs starting together see each other.
    await recordHeteroDeviceRoute(deps, run.operationId, {
      deviceId: brainDeviceId,
      deviceUserId: deps.userId,
      deviceWorkspaceId: brainWorkspaceId,
      heteroType,
    });
    const load = (
      await readDeviceLoads(
        deps.db,
        { userId: deps.userId, workspaceId: deps.workspaceId },
        [{ deviceId: brainDeviceId, workspaceId: brainWorkspaceId }],
        { startedBefore: run.operationId },
      )
    ).get(brainDeviceId);

    const projectId = topic?.projectId ?? appContext?.projectId;
    const isNewConversation =
      !kept &&
      !resumeSessionId &&
      !conversationHistory &&
      !appContext?.threadId &&
      !appContext?.isolationThread;
    if (
      load?.state !== 'full' ||
      !isNewConversation ||
      !projectId ||
      topic?.metadata?.deviceBindingPinned
    )
      return { load };

    const picked = await findRunHand(deps, {
      brain,
      brainDeviceId,
      brainWorkspaceId,
      operationId: run.operationId,
      projectId,
    });
    if (!picked) return { load };

    await deps.topicModel.updateMetadata(run.topicId, { handDevice: picked.target });
    log(
      'execAgent: device %s is full (%d runs, load %s%%), op=%s executes on %s',
      brainDeviceId,
      load.runs,
      load.loadPercent,
      run.operationId,
      picked.target.deviceId,
    );
    const { brainClientKinds, device, target } = picked;
    return { hand: { brainClientKinds, device, picked: true, target } };
  } catch (error) {
    console.error('[heteroDispatch] placing the run failed, keeping its own device', error);
    return {};
  }
};
