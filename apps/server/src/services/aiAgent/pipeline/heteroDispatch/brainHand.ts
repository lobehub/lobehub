import {
  buildBrainExecPrompt,
  buildHeterogeneousSystemPrompt,
} from '@lobechat/heterogeneous-agents';
import type { ManagedDeviceWakeFailureReason } from '@lobechat/observability-otel/modules/managed-device-wake';
import { speakingStylePrompt } from '@lobechat/prompts';
import type {
  DeviceClient,
  ExecAgentResult,
  HeteroBrainExecHandSystemInfo,
  HeteroBrainExecTarget,
  HeteroHandTarget,
} from '@lobechat/types';
import {
  getWorkingDirEffectivePath,
  getWorkingDirSessionPath,
  isShellSafeRunCredential,
  isWorkingDirectorySelectionFixed,
  MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE,
  requiredLocalProxyRuntimesOf,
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
  type ManagedDeviceTarget,
  waitForManagedDeviceOnline,
  wakeManagedDeviceOrReason,
} from '@/server/services/deviceGateway/managedDeviceWake';
import { buildRemoteDeviceHeteroContext } from '@/server/services/heterogeneousAgent/remoteDeviceHeteroContext';
import { issueHandExecEnvTicket } from '@/server/services/managedDeviceCredential/run';
import { restoreOwnedWorktreeBeforeServerRun } from '@/server/services/worktreeCleanup';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import {
  isDeviceNotConnected,
  resolveDeviceDispatchError,
} from '../../helpers/deviceDispatchError';
import { isDeviceResponseTimeout } from '../../helpers/heteroErrors';
import { resolveDeviceWorkingDirectoryConfig } from '../../resolveDeviceWorkingDirectory';
import { DEVICE_SYSTEM_INFO_MAX_AGE_MS } from '../../runFacts';
import type { ExecRunContext } from '../../types';
import { registerDeviceRunWorkingDirectory } from '../deviceRunWorkingDirectory';
import { traceHeteroStage } from '../sendTracing';
import { checkBrainExecSupport, checkHandProxySupport } from '../shareHeteroGate';
import { joinSystemContext } from '../viewedTaskContext';
import { recordHeteroDeviceRoute } from './deviceRoute';
import {
  formatHandWorkspaceContext,
  formatSelectedHandSkillsContext,
  resolveHandWorkspaceInit,
} from './handWorkspaceContext';
import type { PreparedHeteroRun } from './prepare';
import { buildRunAccountRecord, recordRunAccount } from './runAccountRecord';
import { scheduleTimedOutDispatchConfirmation } from './timeoutConfirmation';
import type { HeteroDispatchDeps, HeteroDispatchInput, HeteroRun } from './types';
import { failHeteroDispatch, settleInOrder } from './utils';

const log = debug('lobe-server:ai-agent-service');

/** The Brain is a node LobeHub keeps running, so its failures are never the user's device's. */
const BRAIN_DEVICE = { identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE };

/** Managed cloud Hand devices also belong to LobeHub's managed wake lifecycle. */
const MANAGED_HAND_DEVICE = { identitySource: MANAGED_CLOUD_DEVICE_IDENTITY_SOURCE };

/**
 * Cap best-effort Hand preflight RPCs (`queryDeviceSystemInfo`, git status/branch)
 * so a slow Wi-Fi Hand or massive repository never stalls Brain dispatch for the
 * full 6–20 s gateway timeout.
 */
export const HAND_PREFLIGHT_TIMEOUT_MS = 3_000;

const withBestEffortTimeout = async <T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout?: () => void,
): Promise<T | undefined> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const safePromise = promise.catch(() => undefined);
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      onTimeout?.();
      resolve(undefined);
    }, timeoutMs);
  });
  try {
    return await Promise.race([safePromise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/** Whether the run settled (stopped, failed) before a wake dispatch completed after the response. */
const isRunStopped = async (deps: HeteroDispatchDeps, run: HeteroRun) =>
  !(await new AgentOperationModel(deps.db, deps.userId, deps.workspaceId).isRunningOnTopic(
    run.operationId,
    run.topicId,
  ));

type BrainSupportResult = Awaited<ReturnType<typeof checkBrainExecSupport>>;
type SupportedBrainSupport = Extract<BrainSupportResult, { kind: 'supported' }>;

/**
 * Dispatch a locked-down Brain-Hand run (Claude Code, Codex or Antigravity):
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
    /** Reports the runtime-resolved steer capability for this run. */
    onResolvedLiveSteer?: (liveSteer: boolean) => void;
    prepared: PreparedHeteroRun;
    /** Pre-resolved wakeable managed Hand target from `index.ts` when `handPlan.kind === 'device-wakeable'`. */
    wakeableHandDevice?: ManagedDeviceTarget;
  },
): Promise<ExecAgentResult | undefined> => {
  const {
    agentConfig,
    appContext,
    brainRoute,
    cliDeviceWorkspaceId,
    handPlan,
    heteroType,
    onResolvedLiveSteer,
    prepared,
    wakeableHandDevice,
  } = params;
  // Brain-hand runs Codex via `codex exec` (no `--codex-app-server`), which cannot steer live.
  if (heteroType === 'codex') onResolvedLiveSteer?.(false);
  const {
    agentSystemContext,
    bareRuntime,
    conversationHistory,
    expertiseContext,
    heteroExecArgs,
    heteroParams,
    resumeSessionId,
    selectedSkillIds,
    topic: preparedTopic,
    topicRepos,
    unansweredUserTurns,
  } = prepared;
  // User-configured agent env vars and sandbox GitHub tokens belong to the execution
  // environment (Hand), never to the Brain node.
  const {
    agentEnv: handAgentEnv,
    githubToken: _sandboxGithubToken,
    ...deviceHeteroParams
  } = heteroParams;
  const { agentId: resolvedAgentId, operationId, topicId } = run;
  const { brainDeviceId, brainDeviceWorkspaceId } = brainRoute;
  // Converged default: `device-exec` (`lh device exec|read|edit|write|cp` with
  // local loopback credential proxy or short-lived relay credential). Callers
  // must explicitly request `mode: 'hand-proxy'` to use the legacy `--tools ""`
  // + `lobe_cc` MCP proxy path.
  const isDeviceExecMode = brainRoute.mode !== 'hand-proxy';

  // Fail closed: in `device-exec` mode the Brain CLI retains its native Bash
  // tool, so raw long-lived OAuth tokens must NEVER enter its environment.
  if (
    isDeviceExecMode &&
    brainRoute.runCredential &&
    !isShellSafeRunCredential(brainRoute.runCredential)
  ) {
    const detail =
      'Brain-Hand device-exec mode requires a local-proxy or relay credential and refuses raw OAuth tokens.';
    log('execAgent: brain-hand device-exec refused raw oauth token for brain %s', brainDeviceId);
    return failHeteroDispatch(
      deps,
      run,
      { detail, message: detail },
      { error: detail, message: detail },
    );
  }

  const localProxyRuntimes = requiredLocalProxyRuntimesOf(brainRoute.runCredential);

  const probeBrain = () => {
    const read = (clientKinds: DeviceClient[]) =>
      deviceGateway.readDeviceSystemInfo(deps.userId, brainDeviceId, brainDeviceWorkspaceId, {
        clientKinds,
      });
    return isDeviceExecMode
      ? checkBrainExecSupport(read, { localProxyRuntimes })
      : checkHandProxySupport(read, { localProxyRuntimes });
  };

  // ── Resolve Hand target (never on the Brain) ──────────────────────────────
  // Never route Hand tools back onto the Brain node itself (for example a legacy
  // coding-plan agent whose boundDeviceId still points at the hidden Brain):
  // degrade the Hand to Cloud Sandbox so the Brain stays locked down.
  const effectiveHandPlan: ExecutionPlan =
    (handPlan.kind === 'device' || handPlan.kind === 'device-wakeable') &&
    handPlan.deviceId === brainDeviceId
      ? { kind: 'sandbox', target: 'sandbox' }
      : handPlan;

  const failBrainSupport = (
    support: Exclude<BrainSupportResult, { kind: 'supported' }>,
    wakeFailure?: ManagedDeviceWakeFailureReason,
  ) => {
    const detail =
      support.kind === 'unreachable'
        ? 'The coding-plan Brain node is unreachable. Please retry in a moment.'
        : 'The coding-plan Brain node runs a CLI version too old for Brain-Hand isolation. Update the CLI on the Brain node (`lh update`) or switch the bound cloud device in Agent Settings.';
    log('execAgent: brain-hand refused, brain %s is %s', brainDeviceId, support.kind);
    return failHeteroDispatch(
      deps,
      run,
      {
        ...resolveDeviceDispatchError({
          device: BRAIN_DEVICE,
          isShareVisitor: deps.includeShareVisitor,
          raw: support.kind === 'unreachable' ? 'DEVICE_OFFLINE' : 'DEVICE_NO_CAPABLE_CLIENT',
          wakeFailure,
        }),
        detail,
      },
      { error: detail, message: detail },
    );
  };

  const failManagedHandWake = (wakeFailure: ManagedDeviceWakeFailureReason) => {
    const handDeviceId =
      effectiveHandPlan.kind === 'device' || effectiveHandPlan.kind === 'device-wakeable'
        ? effectiveHandPlan.deviceId
        : 'unknown';
    const detail =
      wakeFailure === 'timeout'
        ? 'The selected cloud device did not come online in time. Please retry in a moment.'
        : `Failed to wake the selected cloud device (${wakeFailure}).`;
    log('execAgent: brain-hand refused, hand %s wake failed (%s)', handDeviceId, wakeFailure);
    return failHeteroDispatch(
      deps,
      run,
      {
        ...resolveDeviceDispatchError({
          device: MANAGED_HAND_DEVICE,
          isShareVisitor: deps.includeShareVisitor,
          raw: 'DEVICE_OFFLINE',
          wakeFailure,
        }),
        detail,
      },
      { error: detail, message: detail },
    );
  };

  const completeDispatch = async ({
    brainSupport,
    isStopped,
    resolvedHandPlan,
  }: {
    brainSupport: SupportedBrainSupport;
    isStopped?: () => Promise<boolean>;
    resolvedHandPlan: ExecutionPlan;
  }): Promise<ExecAgentResult | undefined> => {
    let heteroHand: HeteroHandTarget;
    let handDeviceName: string | undefined;
    let handSystemInfo: HeteroBrainExecHandSystemInfo | undefined;
    let handContextExtra: string | undefined;
    let handWorkspaceContext: string | undefined;
    let selectedHandSkillsContext: string | undefined;
    let handWorktreeContext: { activeWorktree?: { path: string; sourceDirectory?: string } } = {};
    let handUncommittedContext: {
      uncommittedChanges?: Awaited<ReturnType<typeof readUncommittedChanges>>;
    } = {};

    if (resolvedHandPlan.kind === 'device' || resolvedHandPlan.kind === 'device-wakeable') {
      const handDeviceId = resolvedHandPlan.deviceId;
      const handDeviceWorkspaceId = cliDeviceWorkspaceId;
      const deviceModel = new DeviceModel(deps.db, deps.userId, deps.workspaceId);
      const [handDevice, authError, liveHandSystemInfo] = await settleInOrder([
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
        traceHeteroStage('hand system_info', () =>
          isDeviceExecMode && resolvedHandPlan.kind === 'device'
            ? withBestEffortTimeout(
                deviceGateway
                  .queryDeviceSystemInfo(deps.userId, handDeviceId, handDeviceWorkspaceId, {
                    maxAgeMs: DEVICE_SYSTEM_INFO_MAX_AGE_MS,
                  })
                  .catch((err) => {
                    log(
                      'execAgent: failed to query hand system info for %s: %O',
                      handDeviceId,
                      err,
                    );
                    return undefined;
                  }),
                HAND_PREFLIGHT_TIMEOUT_MS,
                () =>
                  log(
                    'execAgent: hand system info timed out after %dms for %s, continuing without it',
                    HAND_PREFLIGHT_TIMEOUT_MS,
                    handDeviceId,
                  ),
              )
            : Promise.resolve(undefined),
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
      const effectiveHandCwd = getWorkingDirEffectivePath(handCwdConfig);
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

      const shouldReadUncommitted =
        resolvedHandPlan.kind === 'device' &&
        !!handCwd &&
        !resumeSessionId &&
        shouldCheckUncommittedChanges({ cwdConfig: handCwdConfig, topic });

      const [uncommitted, handWorkspace] = await Promise.all([
        shouldReadUncommitted
          ? readUncommittedChanges(
              {
                branch: () =>
                  deviceGateway.gitBranch({
                    deviceId: handDeviceId,
                    path: handCwd,
                    userId: deps.userId,
                    workspaceId: handDeviceWorkspaceId,
                  }),
                status: () =>
                  deviceGateway.gitWorkingTreeStatus({
                    deviceId: handDeviceId,
                    path: handCwd,
                    userId: deps.userId,
                    workspaceId: handDeviceWorkspaceId,
                  }),
              },
              handCwd,
              HAND_PREFLIGHT_TIMEOUT_MS,
            )
          : undefined,
        bareRuntime
          ? undefined
          : traceHeteroStage('hand workspace_init', () =>
              resolveHandWorkspaceInit({
                cacheKeyPath: handCwdConfig?.path ?? effectiveHandCwd,
                device: handDevice ?? undefined,
                deviceId: handDeviceId,
                deviceModel,
                deviceWorkspaceId: handDeviceWorkspaceId,
                effectiveCwd: effectiveHandCwd,
                isWaking: resolvedHandPlan.kind === 'device-wakeable',
                resumeSessionId,
                selectedSkillIds,
                userId: deps.userId,
              }),
            ),
      ]);
      if (uncommitted) handUncommittedContext = { uncommittedChanges: uncommitted };

      const localSandbox = isLocalSandboxEnabled(agentConfig.agencyConfig, resolvedHandPlan.target);
      handDeviceName = handDevice?.friendlyName || handDevice?.hostname || undefined;
      const handWorkspaceMode = isDeviceExecMode ? 'device-exec' : 'hand-proxy';
      handWorkspaceContext = formatHandWorkspaceContext(handWorkspace, {
        deviceName: handDeviceName,
        mode: handWorkspaceMode,
        selectedSkillIds,
      });
      selectedHandSkillsContext = resumeSessionId
        ? formatSelectedHandSkillsContext(handWorkspace, {
            mode: handWorkspaceMode,
            selectedSkillIds,
          })
        : undefined;
      const rawHandSystemInfo: HeteroBrainExecHandSystemInfo = {
        ...(liveHandSystemInfo?.arch ? { arch: liveHandSystemInfo.arch } : {}),
        ...(liveHandSystemInfo?.defaultShell
          ? { defaultShell: liveHandSystemInfo.defaultShell }
          : {}),
        ...(liveHandSystemInfo?.desktopPath ? { desktopPath: liveHandSystemInfo.desktopPath } : {}),
        ...(liveHandSystemInfo?.documentsPath
          ? { documentsPath: liveHandSystemInfo.documentsPath }
          : {}),
        ...(liveHandSystemInfo?.downloadsPath
          ? { downloadsPath: liveHandSystemInfo.downloadsPath }
          : {}),
        ...(liveHandSystemInfo?.homePath ? { homePath: liveHandSystemInfo.homePath } : {}),
        ...(handDevice?.platform ? { platform: handDevice.platform } : {}),
      };
      if (Object.keys(rawHandSystemInfo).length > 0) {
        handSystemInfo = rawHandSystemInfo;
      }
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
    } else if (resolvedHandPlan.kind === 'sandbox') {
      heteroHand = { mode: 'cloud-sandbox' };
      const sandboxCwd = prepared.sandbox?.cwd;
      if (sandboxCwd) {
        handContextExtra = `Execution environment: LobeHub cloud sandbox (working directory: ${sandboxCwd}).`;
      }
    } else {
      heteroHand = { mode: 'none' };
    }

    if (isStopped) {
      // Clear `pendingWake` and aim `runningOperation` at the Brain BEFORE the
      // gateway hop, then re-check `isStopped`: if Stop settled the run while
      // `pendingWake` was still true, we abort here without launching; if Stop
      // arrives after this point, it targets the Brain directly.
      try {
        await deps.topicModel.patchRunningOperation(topicId, operationId, {
          deviceId: brainDeviceId,
          deviceWorkspaceId: brainDeviceWorkspaceId,
          heteroType,
          pendingWake: false,
        });
      } catch (err) {
        log('execAgent: failed to clear pendingWake before brain dispatch: %O', err);
      }
      if (await isStopped()) {
        log('execAgent: op=%s settled before brain-hand gateway dispatch, skipping', operationId);
        return undefined;
      }
    }

    // Persist the authoritative Hand target on the durable operation row BEFORE
    // issuing Hand env tickets or dispatching to the Brain so redemption and
    // tool bridges / inspectors read the authoritative target from server state.
    await new AgentOperationModel(deps.db, deps.userId, deps.workspaceId).mergeMetadata(
      operationId,
      { heteroHand },
    );

    const handEnvTicket =
      isDeviceExecMode && heteroHand.mode === 'local-system' && heteroHand.deviceId
        ? await traceHeteroStage('hand env_ticket', () =>
            issueHandExecEnvTicket(deps.db, {
              agentType: heteroType,
              deviceId: heteroHand.deviceId!,
              hasAgentEnv: Boolean(handAgentEnv),
              operationId,
              ...(deps.workspaceId && { runWorkspaceId: deps.workspaceId }),
              userId: deps.userId,
              ...(heteroHand.deviceWorkspaceId && { workspaceId: heteroHand.deviceWorkspaceId }),
            }),
          )
        : undefined;

    const brainExec: HeteroBrainExecTarget | undefined = isDeviceExecMode
      ? {
          ...(handDeviceName ? { deviceName: handDeviceName } : {}),
          ...(heteroHand.deviceId ? { handDeviceId: heteroHand.deviceId } : {}),
          ...(heteroHand.deviceWorkspaceId
            ? { handDeviceWorkspaceId: heteroHand.deviceWorkspaceId }
            : {}),
          ...(handEnvTicket ? { handEnvTicket } : {}),
          ...(handSystemInfo ? { handSystemInfo } : {}),
          ...(heteroHand.workingDirectory
            ? { handWorkingDirectory: heteroHand.workingDirectory }
            : {}),
          mode: heteroHand.mode,
        }
      : undefined;

    const brainSystemPrompt = bareRuntime
      ? deviceHeteroParams.systemPrompt
      : buildHeterogeneousSystemPrompt(heteroType, {
          ...(brainExec ? { brainExec } : { handTools: heteroHand.mode }),
          credentialRequests: prepared.credentialRequests,
          speakingStyle: speakingStylePrompt(agentConfig.chatConfig?.speakingStyle),
          systemRole: agentConfig.systemRole,
        });
    // For providers that do not take an appended system prompt (e.g. Codex, AGY),
    // carry the Brain-Hand `lh device` instructions in `systemContext` so Turn 1
    // still targets the pre-bound Hand device immediately.
    const effectiveHandContext =
      brainExec && !brainSystemPrompt
        ? joinSystemContext(handContextExtra, buildBrainExecPrompt(brainExec))
        : handContextExtra;
    const mergedAgentSystemContext = joinSystemContext(agentSystemContext, effectiveHandContext);
    const brainSystemContext = buildRemoteDeviceHeteroContext({
      ...handWorktreeContext,
      ...handUncommittedContext,
      agentSystemContext: mergedAgentSystemContext,
      conversationHistory: resumeSessionId ? undefined : conversationHistory,
      expertiseContext: resumeSessionId ? undefined : expertiseContext,
      repos: bareRuntime ? undefined : topicRepos,
      unansweredUserTurns,
      workspaceContext: resumeSessionId ? selectedHandSkillsContext : handWorkspaceContext,
    });
    const brainResumeFallbackSystemContext =
      resumeSessionId && (conversationHistory || expertiseContext || handWorkspaceContext)
        ? buildRemoteDeviceHeteroContext({
            ...handWorktreeContext,
            ...handUncommittedContext,
            agentSystemContext: mergedAgentSystemContext,
            conversationHistory,
            expertiseContext,
            repos: bareRuntime ? undefined : topicRepos,
            workspaceContext: handWorkspaceContext,
          })
        : undefined;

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
        ...(brainExec ? { brainExec } : { handTools: heteroHand.mode }),
        clientKinds: brainSupport.clientKinds,
        // Brain always spawns in its own isolated empty directory (`resolveBrainScratchCwd`).
        cwd: undefined,
        deviceId: brainDeviceId,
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

    // A Stop that landed during the gateway hop may have found no process yet.
    // Cancel the newly started Brain process before recording the route.
    if (result.success && (await isStopped?.())) {
      log(
        'execAgent: op=%s stopped during brain-hand dispatch, cancelling on the brain',
        operationId,
      );
      await traceHeteroStage('brain cancel_stopped_dispatch', () =>
        deviceGateway.executeToolCall(
          { deviceId: brainDeviceId, userId: deps.userId, workspaceId: brainDeviceWorkspaceId },
          {
            apiName: 'cancelHeteroTask',
            arguments: JSON.stringify({ signal: 'SIGINT', taskId: operationId }),
            identifier: 'cancelHeteroTask',
          },
          10_000,
        ),
      ).catch((err) => log('execAgent: cancelling a stopped brain-hand dispatch failed: %O', err));
      return undefined;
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

  // Fail closed: a Brain node must advertise the required runtime capability
  // (`hetero-brain-exec-v1` or `hetero-hand-proxy-v1`) before dispatch.
  const initialBrainSupport = await traceHeteroStage(
    isDeviceExecMode ? 'brain exec_probe' : 'brain hand_proxy_probe',
    probeBrain,
  );
  if (initialBrainSupport.kind !== 'supported' && initialBrainSupport.kind !== 'unreachable') {
    return failBrainSupport(initialBrainSupport);
  }

  let brainWakeTarget: ManagedDeviceTarget | undefined;
  if (initialBrainSupport.kind === 'unreachable') {
    const wakeable = await findWakeableManagedDevices(
      { db: deps.db, userId: deps.userId, workspaceId: brainDeviceWorkspaceId },
      [brainDeviceId],
    );
    brainWakeTarget = wakeable.find((d) => d.deviceId === brainDeviceId);
    if (!brainWakeTarget) {
      return failBrainSupport(initialBrainSupport);
    }
  }

  let handWakeTarget: ManagedDeviceTarget | undefined;
  if (effectiveHandPlan.kind === 'device-wakeable') {
    if (wakeableHandDevice?.deviceId === effectiveHandPlan.deviceId) {
      handWakeTarget = wakeableHandDevice;
    } else {
      const wakeable = await findWakeableManagedDevices(
        { db: deps.db, userId: deps.userId, workspaceId: cliDeviceWorkspaceId },
        [effectiveHandPlan.deviceId],
      );
      handWakeTarget = wakeable.find((d) => d.deviceId === effectiveHandPlan.deviceId);
    }
  }

  // Fast path: neither Brain nor Hand requires waking.
  if (!brainWakeTarget && !handWakeTarget) {
    return completeDispatch({
      brainSupport: initialBrainSupport as SupportedBrainSupport,
      resolvedHandPlan: effectiveHandPlan,
    });
  }

  // Wake request(s) run in parallel BEFORE returning the HTTP response so immediate
  // refusals (quota/funds/provider_error) surface synchronously to the caller.
  const [brainWakeFailure, handWakeFailure] = await Promise.all([
    brainWakeTarget
      ? traceHeteroStage('brain wake_device', () =>
          wakeManagedDeviceOrReason(deps.userId, brainWakeTarget, {
            source: 'hetero_dispatch',
          }),
        )
      : undefined,
    handWakeTarget
      ? traceHeteroStage('hand wake_device', () =>
          wakeManagedDeviceOrReason(deps.userId, handWakeTarget, {
            source: 'hetero_dispatch',
          }),
        )
      : undefined,
  ]);
  if (brainWakeFailure) {
    return failBrainSupport(
      initialBrainSupport as Exclude<BrainSupportResult, { kind: 'supported' }>,
      brainWakeFailure,
    );
  }
  if (handWakeFailure) {
    return failManagedHandWake(handWakeFailure);
  }

  // Mark the operation as awaiting managed-device wake BEFORE returning the HTTP
  // response so a user Stop can settle the run immediately (without sending
  // `cancelHeteroTask` to an offline Hand or unstarted Brain) and abort the
  // wake worker below via `isStopped`.
  try {
    await deps.topicModel.patchRunningOperation(topicId, operationId, {
      pendingWake: true,
    });
  } catch (err) {
    log('execAgent: failed to mark runningOperation pendingWake: %O', err);
  }

  // Wait for managed Brain/Hand devices to come online in parallel AFTER the response
  // so HTTP send never blocks for up to 120 s and a user Stop cancels early.
  const isStopped = () => isRunStopped(deps, run);
  afterUnscoped(() =>
    traceHeteroStage('brain_hand_wake_dispatch', async () => {
      try {
        const [brainOnline, handOnline] = await Promise.all([
          brainWakeTarget
            ? waitForManagedDeviceOnline(deps.userId, brainWakeTarget, {
                shouldStop: isStopped,
                source: 'hetero_dispatch',
              })
            : true,
          handWakeTarget
            ? waitForManagedDeviceOnline(deps.userId, handWakeTarget, {
                shouldStop: isStopped,
                source: 'hetero_dispatch',
              })
            : true,
        ]);

        if (await isStopped()) {
          log(
            'execAgent: op=%s settled while brain/hand managed devices woke, not dispatching',
            operationId,
          );
          return;
        }

        let resolvedBrainSupport: BrainSupportResult = initialBrainSupport;
        if (brainWakeTarget) {
          if (!brainOnline) {
            await failBrainSupport(
              initialBrainSupport as Exclude<BrainSupportResult, { kind: 'supported' }>,
              'timeout',
            );
            return;
          }
          resolvedBrainSupport = await traceHeteroStage(
            isDeviceExecMode ? 'brain exec_probe_after_wake' : 'brain hand_proxy_probe_after_wake',
            probeBrain,
          );
          if (resolvedBrainSupport.kind !== 'supported') {
            await failBrainSupport(resolvedBrainSupport);
            return;
          }
        }

        let resolvedHandPlan: ExecutionPlan = effectiveHandPlan;
        if (handWakeTarget && effectiveHandPlan.kind === 'device-wakeable') {
          if (!handOnline) {
            await failManagedHandWake('timeout');
            return;
          }
          resolvedHandPlan = {
            deviceId: effectiveHandPlan.deviceId,
            kind: 'device',
            target: effectiveHandPlan.target,
          };
        }

        await completeDispatch({
          brainSupport: resolvedBrainSupport as SupportedBrainSupport,
          isStopped,
          resolvedHandPlan,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error('[HeteroDispatch] Brain-Hand wake dispatch failed', {
          brainDeviceId,
          error: message,
          operationId,
        });
        await failHeteroDispatch(
          deps,
          run,
          { detail: message, message: 'Hetero agent brain dispatch failed' },
          { error: message, message: 'Hetero agent brain dispatch failed' },
        );
      }
    }),
  );

  return undefined;
};
