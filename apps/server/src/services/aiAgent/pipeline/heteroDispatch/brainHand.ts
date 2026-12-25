import { buildHeterogeneousSystemPrompt } from '@lobechat/heterogeneous-agents';
import type { ManagedDeviceWakeFailureReason } from '@lobechat/observability-otel/modules/managed-device-wake';
import type { ExecAgentResult, HeteroHandTarget } from '@lobechat/types';
import {
  getWorkingDirSessionPath,
  isWorkingDirectorySelectionFixed,
  MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
} from '@lobechat/types';
import debug from 'debug';

import type { HeteroBrainRoute } from '@/business/server/heteroBrainRoute';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { DeviceModel } from '@/database/models/device';
import type { ExecutionPlan } from '@/helpers/executionTarget';
import { isLocalSandboxEnabled } from '@/helpers/executionTarget';
import {
  readUncommittedChanges,
  shouldCheckUncommittedChanges,
} from '@/helpers/uncommittedChanges';
import { deviceGateway } from '@/server/services/deviceGateway';
import { resolveDeviceDispatchAuthorizationFailure } from '@/server/services/deviceGateway/dispatchAuthorization';
import { describeUnavailableManagedDevice } from '@/server/services/deviceGateway/managedDeviceUnavailable';
import {
  findWakeableManagedDevices,
  waitForManagedDeviceOnline,
  wakeManagedDeviceOrReason,
} from '@/server/services/deviceGateway/managedDeviceWake';
import { buildRemoteDeviceHeteroContext } from '@/server/services/heterogeneousAgent/remoteDeviceHeteroContext';
import { restoreOwnedWorktreeBeforeServerRun } from '@/server/services/worktreeCleanup';

import {
  isDeviceNotConnected,
  resolveDeviceDispatchError,
} from '../../helpers/deviceDispatchError';
import { isDeviceResponseTimeout } from '../../helpers/heteroErrors';
import { resolveDeviceWorkingDirectoryConfig } from '../../resolveDeviceWorkingDirectory';
import type { ExecRunContext } from '../../types';
import { registerDeviceRunWorkingDirectory } from '../deviceRunWorkingDirectory';
import { traceHeteroStage } from '../sendTracing';
import { checkHandProxySupport } from '../shareHeteroGate';
import { joinSystemContext } from '../viewedTaskContext';
import { recordHeteroDeviceRoute } from './deviceRoute';
import type { PreparedHeteroRun } from './prepare';
import { buildRunAccountRecord, recordRunAccount } from './runAccountRecord';
import { scheduleTimedOutDispatchConfirmation } from './timeoutConfirmation';
import type { HeteroDispatchDeps, HeteroDispatchInput, HeteroRun } from './types';
import { failHeteroDispatch, settleInOrder } from './utils';

const log = debug('lobe-server:ai-agent-service');

/** The Brain is a node LobeHub keeps running, so its failures are never the user's device's. */
const BRAIN_DEVICE = { identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE };

/**
 * Dispatch a locked-down Brain-Hand Claude Code run:
 * - **Brain** (`brainRoute.brainDeviceId`): hidden platform-managed node running
 *   Claude Code with `--tools "" --strict-mcp-config --disable-slash-commands --setting-sources ""`
 *   in an empty scratch directory, holding the OAuth credential in memory only.
 * - **Hand** (`handPlan`): the user's chosen execution environment (connected
 *   Desktop/cloud device via `LocalSystemRuntime`, or `CloudSandboxRuntime`, or
 *   `none`), persisted authoritatively onto `agent_operations.metadata.heteroHand`
 *   and reached exclusively through `lobe_cc` MCP tools via `HeteroToolBridge`.
 */
export const dispatchBrainHandRun = async (
  deps: HeteroDispatchDeps,
  run: HeteroRun,
  params: {
    agentConfig: ExecRunContext['agentConfig'];
    appContext: ExecRunContext['appContext'];
    brainRoute: HeteroBrainRoute;
    cliDeviceWorkspaceId?: string;
    handPlan: ExecutionPlan;
    heteroType: HeteroDispatchInput['heteroType'];
    prepared: PreparedHeteroRun;
  },
): Promise<ExecAgentResult | undefined> => {
  const {
    agentConfig,
    appContext,
    brainRoute,
    cliDeviceWorkspaceId,
    handPlan,
    heteroType,
    prepared,
  } = params;
  const {
    agentSystemContext,
    bareRuntime,
    conversationHistory,
    expertiseContext,
    heteroExecArgs,
    heteroParams,
    resumeSessionId,
    topic: preparedTopic,
    topicRepos,
    unansweredUserTurns,
  } = prepared;
  const { githubToken: _sandboxGithubToken, ...deviceHeteroParams } = heteroParams;
  const { agentId: resolvedAgentId, operationId, topicId } = run;
  const { brainDeviceId, brainDeviceWorkspaceId } = brainRoute;

  const probeBrain = () =>
    checkHandProxySupport((clientKinds) =>
      deviceGateway.readDeviceSystemInfo(deps.userId, brainDeviceId, brainDeviceWorkspaceId, {
        clientKinds,
      }),
    );

  // Fail closed: a Brain node must advertise `hetero-hand-proxy-v1` so native
  // local tools are guaranteed stripped before any credential is sent.
  let handProxySupport = await traceHeteroStage('brain hand_proxy_probe', probeBrain);
  let wakeFailure: ManagedDeviceWakeFailureReason | undefined;
  if (handProxySupport.kind === 'unreachable') {
    const wakeable = await findWakeableManagedDevices(
      { db: deps.db, userId: deps.userId, workspaceId: brainDeviceWorkspaceId },
      [brainDeviceId],
    );
    const target = wakeable.find((d) => d.deviceId === brainDeviceId);
    if (target) {
      wakeFailure = await wakeManagedDeviceOrReason(deps.userId, target, {
        source: 'hetero_dispatch',
      });
      if (!wakeFailure) {
        if (await waitForManagedDeviceOnline(deps.userId, target, { source: 'hetero_dispatch' }))
          handProxySupport = await traceHeteroStage(
            'brain hand_proxy_probe_after_wake',
            probeBrain,
          );
        else wakeFailure = 'timeout';
      }
    }
  }
  if (handProxySupport.kind !== 'supported') {
    const detail =
      handProxySupport.kind === 'unreachable'
        ? 'The coding-plan Brain node is unreachable. Please retry in a moment.'
        : 'The coding-plan Brain node runs a CLI version too old for Brain-Hand isolation.';
    log('execAgent: brain-hand refused, brain %s is %s', brainDeviceId, handProxySupport.kind);
    return failHeteroDispatch(
      deps,
      run,
      {
        ...resolveDeviceDispatchError({
          device: BRAIN_DEVICE,
          isShareVisitor: deps.includeShareVisitor,
          raw:
            handProxySupport.kind === 'unreachable' ? 'DEVICE_OFFLINE' : 'DEVICE_NO_CAPABLE_CLIENT',
          wakeFailure,
        }),
        detail,
      },
      { error: detail, message: detail },
    );
  }

  // ── Resolve Hand target & working directory (never on the Brain) ──────────
  // Never route Hand tools back onto the Brain node itself (for example a legacy
  // coding-plan agent whose boundDeviceId still points at the hidden Brain):
  // degrade the Hand to Cloud Sandbox so the Brain stays locked down.
  const effectiveHandPlan: ExecutionPlan =
    (handPlan.kind === 'device' || handPlan.kind === 'device-wakeable') &&
    handPlan.deviceId === brainDeviceId
      ? { kind: 'sandbox', target: 'sandbox' }
      : handPlan;

  let heteroHand: HeteroHandTarget;
  let handContextExtra: string | undefined;
  let handWorktreeContext: { activeWorktree?: { path: string; sourceDirectory?: string } } = {};
  let handUncommittedContext: {
    uncommittedChanges?: Awaited<ReturnType<typeof readUncommittedChanges>>;
  } = {};

  if (effectiveHandPlan.kind === 'device' || effectiveHandPlan.kind === 'device-wakeable') {
    const handDeviceId = effectiveHandPlan.deviceId;
    const handDeviceWorkspaceId = cliDeviceWorkspaceId;
    const deviceModel = new DeviceModel(deps.db, deps.userId, deps.workspaceId);
    const [handDevice, authError] = await settleInOrder([
      traceHeteroStage(
        'hand bound_device',
        async () =>
          (await deviceModel.findByDeviceId(handDeviceId)) ??
          (await deviceModel.findWorkspaceDeviceById(handDeviceId)),
      ),
      traceHeteroStage('hand authorization', () =>
        resolveDeviceDispatchAuthorizationFailure(
          deps.db,
          deps.userId,
          handDeviceId,
          handDeviceWorkspaceId,
        ),
      ),
    ]);
    if (authError) {
      const detail = 'The selected execution device is no longer available for this run.';
      return failHeteroDispatch(
        deps,
        run,
        {
          ...resolveDeviceDispatchError({
            device: null,
            isShareVisitor: deps.includeShareVisitor,
            raw: 'DEVICE_NOT_FOUND',
          }),
          detail,
          errorData: authError,
        },
        { error: 'DEVICE_NOT_FOUND', errorData: authError, message: detail },
      );
    }

    const restored =
      preparedTopic && topicId
        ? await restoreOwnedWorktreeBeforeServerRun({
            db: deps.db,
            metadata: preparedTopic.metadata,
            topicId,
            userId: deps.userId,
            workspaceId: deps.workspaceId,
          })
        : undefined;
    const topic =
      preparedTopic && restored
        ? { ...preparedTopic, metadata: restored.metadata ?? undefined }
        : preparedTopic;

    const fixedToAgentDirectory = isWorkingDirectorySelectionFixed(agentConfig.agencyConfig);
    const handCwdConfig = resolveDeviceWorkingDirectoryConfig({
      deviceDefaultCwd: handDevice?.defaultCwd,
      deviceId: handDeviceId,
      devicePlatform: handDevice?.platform,
      fixedToAgentDirectory,
      initialWorkingDirectory: appContext?.initialTopicMetadata?.workingDirectory,
      initialWorkingDirectoryConfig: appContext?.initialTopicMetadata?.workingDirectoryConfig,
      repos: topicRepos,
      topicDeviceId: topic?.metadata?.boundDeviceId,
      topicWorkingDirectory: topic?.metadata?.workingDirectory,
      topicWorkingDirectoryConfig: topic?.metadata?.workingDirectoryConfig,
      workingDirByDevice: agentConfig.agencyConfig?.workingDirByDevice,
    });
    const handCwd = getWorkingDirSessionPath(handCwdConfig);
    const worktreePath = handCwdConfig?.git?.activeWorktree;
    if (worktreePath && worktreePath !== handCwd) {
      handWorktreeContext = { activeWorktree: { path: worktreePath, sourceDirectory: handCwd } };
    }

    await settleInOrder([
      deps.bindTopicWorkingDirectory({
        config: handCwdConfig,
        currentDeviceId: topic?.metadata?.boundDeviceId,
        currentWorkingDirectory: fixedToAgentDirectory
          ? undefined
          : topic?.metadata?.workingDirectory,
        deviceId: handDeviceId,
        topicId,
      }),
      registerDeviceRunWorkingDirectory(deviceModel, handDevice, handCwdConfig),
    ]);

    if (
      handCwd &&
      !resumeSessionId &&
      shouldCheckUncommittedChanges({ cwdConfig: handCwdConfig, topic })
    ) {
      const probe = { deviceId: handDeviceId, path: handCwd, userId: deps.userId };
      const uncommitted = await readUncommittedChanges(
        {
          branch: () => deviceGateway.gitBranch({ ...probe, workspaceId: handDeviceWorkspaceId }),
          status: () =>
            deviceGateway.gitWorkingTreeStatus({ ...probe, workspaceId: handDeviceWorkspaceId }),
        },
        handCwd,
      );
      if (uncommitted) handUncommittedContext = { uncommittedChanges: uncommitted };
    }

    const localSandbox = isLocalSandboxEnabled(agentConfig.agencyConfig, effectiveHandPlan.target);
    heteroHand = {
      deviceId: handDeviceId,
      ...(handDeviceWorkspaceId ? { deviceWorkspaceId: handDeviceWorkspaceId } : {}),
      ...(localSandbox
        ? {
            localSandbox: true,
            localSandboxNetwork: agentConfig.agencyConfig?.localSandboxNetwork === true,
          }
        : {}),
      mode: 'local-system',
      ...(handCwd ? { workingDirectory: handCwd } : {}),
    };
    if (handCwd) {
      handContextExtra = `Execution environment working directory on the user's device: ${handCwd}`;
    }
  } else if (effectiveHandPlan.kind === 'sandbox') {
    heteroHand = { mode: 'cloud-sandbox' };
    const sandboxCwd = prepared.sandbox?.cwd;
    if (sandboxCwd) {
      handContextExtra = `Execution environment: LobeHub cloud sandbox (working directory: ${sandboxCwd}).`;
    }
  } else {
    heteroHand = { mode: 'none' };
  }

  // Persist the authoritative Hand target on the durable operation row BEFORE
  // dispatching to the Brain so every `aiAgent.heteroToolExec` call reads it
  // strictly from server state.
  await new AgentOperationModel(deps.db, deps.userId, deps.workspaceId).mergeMetadata(operationId, {
    heteroHand,
  });

  const mergedAgentSystemContext = joinSystemContext(agentSystemContext, handContextExtra);
  const brainSystemContext = buildRemoteDeviceHeteroContext({
    ...handWorktreeContext,
    ...handUncommittedContext,
    agentSystemContext: mergedAgentSystemContext,
    conversationHistory: resumeSessionId ? undefined : conversationHistory,
    expertiseContext: resumeSessionId ? undefined : expertiseContext,
    repos: bareRuntime ? undefined : topicRepos,
    unansweredUserTurns,
  });
  const brainResumeFallbackSystemContext =
    resumeSessionId && (conversationHistory || expertiseContext)
      ? buildRemoteDeviceHeteroContext({
          ...handWorktreeContext,
          ...handUncommittedContext,
          agentSystemContext: mergedAgentSystemContext,
          conversationHistory,
          expertiseContext,
          repos: bareRuntime ? undefined : topicRepos,
        })
      : undefined;
  const brainSystemPrompt = bareRuntime
    ? deviceHeteroParams.systemPrompt
    : buildHeterogeneousSystemPrompt(heteroType, {
        handTools: heteroHand.mode,
        systemRole: agentConfig.systemRole,
      });

  const dispatchedAt = new Date();
  const runAccountRecorded = brainRoute.planPurchaseId
    ? recordRunAccount(
        deps,
        operationId,
        buildRunAccountRecord({
          deviceId: brainDeviceId,
          plan: {
            applied: Boolean(brainRoute.runCredential),
            purchaseId: brainRoute.planPurchaseId,
          },
          scheduledAt: dispatchedAt,
        }),
      )
    : undefined;
  const result = await traceHeteroStage('brain gateway_dispatch', () =>
    deviceGateway.dispatchAgentRun({
      ...deviceHeteroParams,
      agentId: resolvedAgentId,
      args: heteroExecArgs,
      clientKinds: handProxySupport.clientKinds,
      // Brain always spawns in its own isolated empty directory (`resolveBrainScratchCwd`).
      cwd: undefined,
      deviceId: brainDeviceId,
      handTools: heteroHand.mode,
      ingestWorkspaceId: deps.workspaceId,
      resumeFallbackSystemContext: brainResumeFallbackSystemContext,
      ...(brainRoute.runCredential && { runCredential: brainRoute.runCredential }),
      systemContext: brainSystemContext,
      systemPrompt: brainSystemPrompt,
      workspaceId: brainDeviceWorkspaceId,
    }),
  );
  await runAccountRecorded;

  if (!result.success) {
    const unavailable =
      isDeviceNotConnected(result.error) && !deps.includeShareVisitor
        ? await describeUnavailableManagedDevice(
            { userId: deps.userId, workspaceId: brainDeviceWorkspaceId },
            brainDeviceId,
          )
        : undefined;
    const finalize = {
      ...resolveDeviceDispatchError({
        device: BRAIN_DEVICE,
        isShareVisitor: deps.includeShareVisitor,
        raw: result.error,
        unavailable,
      }),
      detail: result.error ?? 'Brain device dispatch failed',
      deviceRoute: {
        deviceId: brainDeviceId,
        userId: deps.userId,
        ...(brainDeviceWorkspaceId ? { workspaceId: brainDeviceWorkspaceId } : {}),
      },
      errorData: result.errorData,
    };
    const failure = {
      error: result.error,
      errorData: result.errorData,
      message: 'Hetero agent brain dispatch failed',
    };
    if (!isDeviceResponseTimeout(result.error)) {
      log('execAgent: brain-hand dispatch failed: %s', result.error);
      return failHeteroDispatch(deps, run, finalize, failure);
    }
    scheduleTimedOutDispatchConfirmation(deps, run, { dispatchedAt, finalize, result: failure });
  }

  // Record the Brain device as the running operation's process host so Stop/Cancel
  // reaches the Claude Code process on the Brain, while `topic.metadata.boundDeviceId`
  // remains on the user's Hand device.
  try {
    await deps.topicModel.patchRunningOperation(topicId, operationId, {
      deviceId: brainDeviceId,
      deviceWorkspaceId: brainDeviceWorkspaceId,
      heteroType,
    });
    await recordHeteroDeviceRoute(deps, operationId, {
      deviceId: brainDeviceId,
      deviceUserId: deps.userId,
      deviceWorkspaceId: brainDeviceWorkspaceId,
      heteroType,
    });
  } catch (err) {
    log('execAgent: failed to patch runningOperation with brain device info: %O', err);
  }

  return undefined;
};
