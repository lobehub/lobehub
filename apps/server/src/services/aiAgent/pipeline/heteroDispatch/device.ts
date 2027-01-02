import { claudeCodeAgentEnvPicksLogin } from '@lobechat/heterogeneous-agents/quota';
import type { ManagedDeviceWakeFailureReason } from '@lobechat/observability-otel/modules/managed-device-wake';
import type { ExecAgentResult } from '@lobechat/types';
import {
  ChatErrorType,
  DEVICE_LOGIN_RUN_ACCOUNT_ID,
  getWorkingDirSessionPath,
  isWorkingDirectorySelectionFixed,
  requiredLocalProxyRuntimesOf,
} from '@lobechat/types';
import debug from 'debug';

import { describeDeviceAgentRunAccount } from '@/business/server/deviceAgentRunAccountDescription';
import { resolveDeviceAgentRunCredential } from '@/business/server/deviceAgentRunCredential';
import { AgentOperationModel } from '@/database/models/agentOperation';
import { DeviceModel } from '@/database/models/device';
import type { ExecutionPlan } from '@/helpers/executionTarget';
import {
  readUncommittedChanges,
  shouldCheckUncommittedChanges,
} from '@/helpers/uncommittedChanges';
import { AgentQuotaService } from '@/server/services/agentQuota';
import { deviceGateway } from '@/server/services/deviceGateway';
import { resolveDeviceDispatchAuthorizationFailure } from '@/server/services/deviceGateway/dispatchAuthorization';
import { describeUnavailableManagedDevice } from '@/server/services/deviceGateway/managedDeviceUnavailable';
import {
  type ManagedDeviceTarget,
  waitForManagedDeviceOnline,
  wakeManagedDeviceOrReason,
} from '@/server/services/deviceGateway/managedDeviceWake';
import { buildRemoteDeviceHeteroContext } from '@/server/services/heterogeneousAgent/remoteDeviceHeteroContext';
import { issueRunCredentialTicket } from '@/server/services/managedDeviceCredential/run';
import { restoreOwnedWorktreeBeforeServerRun } from '@/server/services/worktreeCleanup';
import { afterUnscoped } from '@/server/utils/scheduleAfterResponse';

import {
  isDeviceNotConnected,
  resolveDeviceDispatchError,
} from '../../helpers/deviceDispatchError';
import {
  isDeviceResponseTimeout,
  supportsCloudHeterogeneousSandbox,
} from '../../helpers/heteroErrors';
import { resolveDeviceWorkingDirectoryConfig } from '../../resolveDeviceWorkingDirectory';
import type { ExecRunContext } from '../../types';
import { selectCodexDeviceDispatch } from '../codexDeviceRuntime';
import { registerDeviceRunWorkingDirectory } from '../deviceRunWorkingDirectory';
import { traceHeteroStage } from '../sendTracing';
import {
  checkCallerToolsSupport,
  checkDenyToolPermissionsSupport,
  checkLocalProxySupport,
} from '../shareHeteroGate';
import { forDeviceRuntime } from './codexCollaboration';
import { prepareCodexHostedLogin } from './codexHostedLogin';
import { recordHeteroDeviceRoute } from './deviceRoute';
import type { PreparedHeteroRun } from './prepare';
import { resolveTopicRunAccount } from './runAccount';
import {
  buildRunAccountRecord,
  recordRunAccount,
  type RunAccountPlanAccount,
} from './runAccountRecord';
import { scheduleTimedOutDispatchConfirmation } from './timeoutConfirmation';
import type { HeteroDispatchDeps, HeteroDispatchInput, HeteroRun } from './types';
import { failHeteroDispatch, settleInOrder } from './utils';

const log = debug('lobe-server:ai-agent-service');

/** A plan `dispatchToCliDevice` can act on: a waking device is woken first. */
type CliDispatchPlan = Exclude<ExecutionPlan, { kind: 'device-wakeable' }>;

type CliDispatchParams = Parameters<typeof dispatchToCliDevice>[2];

/**
 * The Claude Code account the agent's Manage-accounts choice routes this run
 * to. The device maps it to one of its own logins: without it the device
 * always spawned on its default login, whatever account the user picked.
 * An agent whose env picks its own login, or the quota service failing, means
 * no routing — the run must not be blocked by account bookkeeping.
 */
const resolveClaudeAccountPlan = async (
  deps: HeteroDispatchDeps,
  params: {
    agentId: string;
    /** Gateway id of the device the run is dispatched to. */
    deviceId: string;
    heteroType: HeteroDispatchInput['heteroType'];
    heterogeneousProvider: HeteroDispatchInput['heterogeneousProvider'];
  },
) => {
  if (params.heteroType !== 'claude-code') return;
  if (claudeCodeAgentEnvPicksLogin(params.heterogeneousProvider?.env)) return;

  try {
    const quota = new AgentQuotaService(deps.db, deps.userId, deps.workspaceId);
    // The device's own account choice wins; an agent-wide pin made on another
    // machine must not block this one.
    const plan = await quota.planDeviceRun(params.agentId, {
      deviceId: await quota.resolveDeviceRowId(params.deviceId),
      provider: 'claude-code',
    });
    return plan ?? undefined;
  } catch (err) {
    log('execAgent: Claude Code account routing failed: %O', err);
    return;
  }
};

const describePlanAccount = async (
  scope: { userId: string; workspaceId?: string },
  purchaseId: string | undefined,
  applied: boolean,
): Promise<RunAccountPlanAccount | undefined> => {
  if (!purchaseId) return;
  try {
    const description = await describeDeviceAgentRunAccount({
      ...scope,
      accountId: purchaseId,
    });
    return {
      applied,
      ...(description?.issue && { issue: description.issue }),
      ...(description?.providerAccountId && {
        providerAccountId: description.providerAccountId,
      }),
      purchaseId,
    };
  } catch (error) {
    log('execAgent: describe run account failed: %O', error);
    return { applied, purchaseId };
  }
};

/**
 * Dispatch a local CLI hetero agent to the device its execution plan routed it
 * to: pick the Codex runtime, resolve and bind the working directory, build the
 * device-only system context, dispatch, and record the device route so a stop
 * request reaches the process.
 *
 * Returns the terminal error result when the run cannot start, `undefined`
 * once the device accepted it — or may have, when only its ack timed out.
 */
export const dispatchToCliDevice = async (
  deps: HeteroDispatchDeps,
  run: HeteroRun,
  params: {
    agentConfig: ExecRunContext['agentConfig'];
    appContext: ExecRunContext['appContext'];
    cliDeviceWorkspaceId?: string;
    heteroPlan: CliDispatchPlan;
    heteroType: HeteroDispatchInput['heteroType'];
    heterogeneousProvider: HeteroDispatchInput['heterogeneousProvider'];
    /**
     * For a dispatch that runs after the response, when a Stop can land while
     * it prepares: checked right before the gateway hop (a stopped run is not
     * sent) and right after it (a run stopped mid-hop is cancelled on the
     * device). The synchronous send leaves it out: the client cannot stop a
     * run it has not been told about yet.
     */
    isStopped?: () => Promise<boolean>;
    /** Reports the runtime-resolved steer capability for this run (e.g. Codex app-server vs exec). */
    onResolvedLiveSteer?: (liveSteer: boolean) => void;
    prepared: PreparedHeteroRun;
    /** Why the managed device woken for this run is not online, when it is not. */
    wakeFailure?: ManagedDeviceWakeFailureReason;
  },
): Promise<ExecAgentResult | undefined> => {
  const {
    agentConfig,
    appContext,
    cliDeviceWorkspaceId,
    heteroPlan,
    heteroType,
    heterogeneousProvider,
    isStopped,
    onResolvedLiveSteer,
    prepared,
    wakeFailure,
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
  // The resolved GitHub credential is for the cloud sandbox only: a device may belong to another member.
  const { githubToken: _sandboxGithubToken, ...deviceHeteroParams } = heteroParams;
  const { agentId: resolvedAgentId, operationId, topicId } = run;

  const dispatchDeviceId = heteroPlan.kind === 'device' ? heteroPlan.deviceId : undefined;
  if (!dispatchDeviceId) {
    log('execAgent: hetero executionTarget=device but no boundDeviceId set');
    return failHeteroDispatch(
      deps,
      run,
      {
        detail: !supportsCloudHeterogeneousSandbox(heteroType)
          ? 'No device bound. Pick a local or connected device in the Execution Device switcher.'
          : 'No device bound. Pick a device in the Execution Device switcher, or switch to Cloud sandbox.',
        errorType: ChatErrorType.DeviceNotBound,
        message: 'No bound device for hetero agent',
      },
      { error: 'No bound device', message: 'Hetero agent requires a bound device' },
    );
  }
  // The Codex runtime, the device row and the Claude Code account are three
  // independent reads keyed only by the device, so they run together. All of
  // them are reads: a rejected Codex runtime below still leaves nothing written.
  // The device row lives in the DB (the gateway only knows live connections),
  // so read it directly rather than via deviceGateway. The bound device may be
  // personal (userId-scoped) or a workspace device (workspace-scoped) — look
  // up both so its defaultCwd resolves.
  const deviceModelForCwd = new DeviceModel(deps.db, deps.userId, deps.workspaceId);
  const [codexRuntime, boundDevice, devicePlan, denySupport, callerToolsSupport] =
    await settleInOrder([
      traceHeteroStage('device codex_runtime', () =>
        selectCodexDeviceDispatch({
          db: deps.db,
          heterogeneousProvider,
          heteroType,
          readSystemInfo: (clientKinds) =>
            deviceGateway.readDeviceSystemInfo(
              deps.userId,
              dispatchDeviceId,
              cliDeviceWorkspaceId,
              { clientKinds },
            ),
          resume: Boolean(resumeSessionId),
          userId: deps.userId,
        }),
      ),
      traceHeteroStage(
        'device bound_device',
        async () =>
          (await deviceModelForCwd.findByDeviceId(dispatchDeviceId)) ??
          (await deviceModelForCwd.findWorkspaceDeviceById(dispatchDeviceId)),
      ),
      traceHeteroStage('device account_routing', () =>
        resolveClaudeAccountPlan(deps, {
          agentId: resolvedAgentId,
          deviceId: dispatchDeviceId,
          heteroType,
          heterogeneousProvider,
        }),
      ),
      // Only Claude Code raises the permission requests the flag answers.
      traceHeteroStage('device deny_tool_permissions', async () =>
        deviceHeteroParams.denyToolPermissions && heteroType === 'claude-code'
          ? checkDenyToolPermissionsSupport((clientKinds) =>
              deviceGateway.readDeviceSystemInfo(
                deps.userId,
                dispatchDeviceId,
                cliDeviceWorkspaceId,
                { clientKinds },
              ),
            )
          : undefined,
      ),
      traceHeteroStage('device caller_tools', async () =>
        deviceHeteroParams.callerTools?.length || deviceHeteroParams.builtinTools === 'none'
          ? checkCallerToolsSupport((clientKinds) =>
              deviceGateway.readDeviceSystemInfo(
                deps.userId,
                dispatchDeviceId,
                cliDeviceWorkspaceId,
                { clientKinds },
              ),
            )
          : undefined,
      ),
    ]);
  const accountRouting = devicePlan?.routing ?? undefined;
  const claudeAccountRouting = heteroType === 'codex' ? undefined : accountRouting;
  const codexAccountRouting = heteroType === 'codex' ? accountRouting : undefined;
  if (codexRuntime.kind === 'error') {
    return failHeteroDispatch(
      deps,
      run,
      { detail: codexRuntime.message, message: 'Native Codex dispatch rejected' },
      { error: codexRuntime.message, message: codexRuntime.message },
    );
  }
  // An `lh` that ignores `denyToolPermissions` would let a share visitor
  // approve actions on the owner's machine, so the run does not go out.
  if (denySupport && denySupport.kind !== 'supported') {
    const unreachable = denySupport.kind === 'unreachable';
    const detail = unreachable
      ? 'The device did not report whether it can run a shared agent safely.'
      : 'This device runs a LobeHub app or CLI too old to run a shared agent safely. Update it to let visitors use this agent.';
    log('execAgent: share run refused, device %s is %s', dispatchDeviceId, denySupport.kind);
    return failHeteroDispatch(
      deps,
      run,
      {
        detail,
        // Unreachable reads like any unavailable device: the visitor may retry.
        ...(unreachable && { errorType: ChatErrorType.ShareHeteroDeviceUnavailable }),
        message: unreachable ? ChatErrorType.ShareHeteroDeviceUnavailable : detail,
      },
      { error: detail, message: detail },
    );
  }
  if (callerToolsSupport && callerToolsSupport.kind !== 'supported') {
    const detail =
      callerToolsSupport.kind === 'unreachable'
        ? 'The device did not report whether it can run caller tools.'
        : 'This device runs a LobeHub app or CLI too old to run caller tools. Update it to use this agent through the API with tools.';
    log(
      'execAgent: caller tools refused, device %s is %s',
      dispatchDeviceId,
      callerToolsSupport.kind,
    );
    return failHeteroDispatch(
      deps,
      run,
      {
        detail,
        ...(callerToolsSupport.kind !== 'unreachable' && {
          errorType: ChatErrorType.DeviceClientUnsupported,
        }),
        message: detail,
      },
      { error: detail, message: detail },
    );
  }
  const hostedCodexLogin = await traceHeteroStage('device codex_hosted_login', async () =>
    prepareCodexHostedLogin(deps, {
      // A machine can have separate personal and workspace registrations with the
      // same deviceId. Check the enroller of the actual dispatch target.
      device:
        heteroType === 'codex' &&
        boundDevice &&
        (boundDevice.workspaceId ?? undefined) !== cliDeviceWorkspaceId
          ? cliDeviceWorkspaceId
            ? await deviceModelForCwd.findWorkspaceDeviceById(dispatchDeviceId)
            : await deviceModelForCwd.findPersonalByDeviceId(dispatchDeviceId)
          : boundDevice,
      deviceWorkspaceId: cliDeviceWorkspaceId,
      heteroType,
      heterogeneousProvider,
      readSystemInfo: (clientKinds) =>
        deviceGateway.readDeviceSystemInfo(deps.userId, dispatchDeviceId, cliDeviceWorkspaceId, {
          clientKinds,
        }),
      resume: Boolean(resumeSessionId),
    }),
  );

  // A turn the server starts on its own (a delegated task reporting back)
  // never passed the composer's restore step: bring back the worktree a
  // cleanup removed, so the CLI does not spawn in a folder that is gone.
  const restored =
    preparedTopic && topicId
      ? await traceHeteroStage('device restore_owned_worktree', () =>
          restoreOwnedWorktreeBeforeServerRun({
            db: deps.db,
            metadata: preparedTopic.metadata,
            topicId,
            userId: deps.userId,
            workspaceId: deps.workspaceId,
          }),
        )
      : undefined;
  const topic =
    preparedTopic && restored
      ? { ...preparedTopic, metadata: restored.metadata ?? undefined }
      : preparedTopic;

  // Resolve the working directory for the run: a topic-level override
  // wins, else the device's user-configured defaultCwd.
  const dispatchWorkspaceId = cliDeviceWorkspaceId;
  // Resolve via the shared precedence helper so dispatch, workspace-init,
  // and the new-topic backfill below all agree on the cwd.
  // A member cannot move a run out of a directory the author fixed.
  const fixedToAgentDirectory = isWorkingDirectorySelectionFixed(agentConfig.agencyConfig);
  const deviceCwdConfig = resolveDeviceWorkingDirectoryConfig({
    deviceDefaultCwd: boundDevice?.defaultCwd,
    deviceId: dispatchDeviceId,
    devicePlatform: boundDevice?.platform,
    fixedToAgentDirectory,
    initialWorkingDirectory: appContext?.initialTopicMetadata?.workingDirectory,
    initialWorkingDirectoryConfig: appContext?.initialTopicMetadata?.workingDirectoryConfig,
    // The run's repos, so a directory that IS one of them is skipped: this
    // device cannot have it (`owner/repo` is a cloud repo identifier).
    repos: topicRepos,
    topicDeviceId: topic?.metadata?.boundDeviceId,
    topicWorkingDirectory: topic?.metadata?.workingDirectory,
    topicWorkingDirectoryConfig: topic?.metadata?.workingDirectoryConfig,
    workingDirByDevice: agentConfig.agencyConfig?.workingDirByDevice,
  });
  // Local CLIs (Claude Code, Codex) key their sessions by cwd, so the spawn cwd
  // stays on the SOURCE repo, mirroring the client's `conversationLifecycle`.
  // The active worktree is a record the agent may already have deleted:
  // spawning in it would lose the session, or fail the run outright once the
  // directory is gone. The agent is told about it in the system context instead.
  // A worktree the app created on the first send is where the session starts
  // (`getWorkingDirSessionPath`), so it needs no description.
  const deviceCwd = getWorkingDirSessionPath(deviceCwdConfig);
  const worktreePath = deviceCwdConfig?.git?.activeWorktree;
  const worktreeContext =
    worktreePath && worktreePath !== deviceCwd
      ? { activeWorktree: { path: worktreePath, sourceDirectory: deviceCwd } }
      : {};

  // An unbound topic has no pinned cwd yet: the directory was only
  // recorded at agent level (`workingDirByDevice`) when no topic existed.
  // Persist the resolved cwd onto the topic so the sidebar groups it
  // under the right project and the next turn reuses the same directory.
  //
  // The registry recheck is a read the topic write cannot change, so it runs
  // alongside it and still lands right before the dispatch. It fails closed:
  // a missing device refuses the dispatch, and a failed read throws before it.
  const [, authorizationError] = await settleInOrder([
    traceHeteroStage('device bind_working_directory', () =>
      deps.bindTopicWorkingDirectory({
        config: deviceCwdConfig,
        currentDeviceId: topic?.metadata?.boundDeviceId,
        // Under a fixed directory the topic is re-pinned to where it really
        // ran, rather than keep a member's earlier pick it no longer uses.
        currentWorkingDirectory: fixedToAgentDirectory
          ? undefined
          : topic?.metadata?.workingDirectory,
        deviceId: dispatchDeviceId,
        topicId,
      }),
    ),
    traceHeteroStage('device authorization', () =>
      resolveDeviceDispatchAuthorizationFailure(
        deps.db,
        deps.userId,
        dispatchDeviceId,
        dispatchWorkspaceId,
      ),
    ),
  ]);

  // Build only device-relevant context instead of reusing the cloud-sandbox one
  // (which describes an ephemeral /workspace + pre-cloned repos and would mislead
  // the agent). The spawned CLI already receives deviceCwd as its actual cwd.
  // A project conversation in the agent's own working directory may be on top
  // of someone's uncommitted work: a fresh CLI session is told to take a
  // worktree first (a resumed one already was, and now finds its own changes).
  const probe = { deviceId: dispatchDeviceId, path: deviceCwd ?? '', userId: deps.userId };
  const uncommittedChanges =
    deviceCwd &&
    !resumeSessionId &&
    shouldCheckUncommittedChanges({ cwdConfig: deviceCwdConfig, topic })
      ? await traceHeteroStage('device uncommitted_changes', () =>
          readUncommittedChanges(
            {
              branch: () => deviceGateway.gitBranch({ ...probe, workspaceId: dispatchWorkspaceId }),
              status: () =>
                deviceGateway.gitWorkingTreeStatus({ ...probe, workspaceId: dispatchWorkspaceId }),
            },
            deviceCwd,
          ),
        )
      : undefined;
  // Where to work and whose changes not to touch guard an agent that can edit
  // files, whatever else `runtimePrompt: 'none'` leaves out.
  const editsFiles = heteroParams.builtinTools !== 'none';
  const uncommittedContext = uncommittedChanges && editsFiles ? { uncommittedChanges } : {};
  const deviceWorktreeContext = editsFiles ? worktreeContext : {};
  const deviceSystemContext = buildRemoteDeviceHeteroContext({
    ...deviceWorktreeContext,
    ...uncommittedContext,
    agentSystemContext,
    conversationHistory: resumeSessionId ? undefined : conversationHistory,
    // Fresh sessions only; see `prepareHeteroRun`.
    expertiseContext: resumeSessionId ? undefined : expertiseContext,
    repos: bareRuntime ? undefined : topicRepos,
    unansweredUserTurns,
  });
  const deviceResumeFallbackSystemContext =
    resumeSessionId && (conversationHistory || expertiseContext)
      ? buildRemoteDeviceHeteroContext({
          ...deviceWorktreeContext,
          ...uncommittedContext,
          agentSystemContext,
          conversationHistory,
          expertiseContext,
          repos: bareRuntime ? undefined : topicRepos,
        })
      : undefined;

  // A Stop that settled the run while it prepared found no process to cancel;
  // sending it now would start a CLI nobody can see. The stop path already
  // settled the operation and its marker, so there is nothing left to write.
  if (!authorizationError && (await isStopped?.())) {
    log('execAgent: op=%s stopped while its dispatch prepared, not dispatching', operationId);
    return undefined;
  }

  // Only a run that is authorized and actually going out may widen the
  // device's file-route allowlist.
  if (!authorizationError) {
    await traceHeteroStage('device register_working_directory', () =>
      registerDeviceRunWorkingDirectory(deviceModelForCwd, boundDevice, deviceCwdConfig),
    );
  }

  // A credential the deployment supplies for this run travels with the
  // request, so the device never has to store it. Resolved last, right before
  // the dispatch, so it is never fetched for a run that does not go out.
  // What the requester allowed the agent to use is only referenced: the device redeems the ticket
  // with its own identity (a managed cloud computer) or its owner's login (a computer the requester
  // connected themselves), so any other device gets nothing.
  let planPurchaseId: string | undefined;
  let choseDeviceLogin = false;
  const [planCredential, credentialTicket] = authorizationError
    ? []
    : await Promise.all([
        traceHeteroStage('device run_credential', async () => {
          const scope = {
            userId: deps.userId,
            ...(dispatchWorkspaceId ? { workspaceId: dispatchWorkspaceId } : {}),
          };
          const accountId = await resolveTopicRunAccount({
            request: {
              ...scope,
              agentId: resolvedAgentId,
              agentType: deviceHeteroParams.agentType,
              deviceId: dispatchDeviceId,
            },
            topicId,
            topicModel: deps.topicModel,
          });
          // An explicit choice of the device's own login names no plan to describe or skip.
          choseDeviceLogin = accountId === DEVICE_LOGIN_RUN_ACCOUNT_ID;
          planPurchaseId = choseDeviceLogin ? undefined : accountId;
          return resolveDeviceAgentRunCredential({
            ...scope,
            ...(accountId ? { accountId } : {}),
            agentId: resolvedAgentId,
            agentType: deviceHeteroParams.agentType,
            deviceId: dispatchDeviceId,
            operationId,
          });
        }),
        traceHeteroStage('device credential_ticket', () =>
          issueRunCredentialTicket(deps.db, {
            deviceId: dispatchDeviceId,
            operationId,
            userId: deps.userId,
            ...(deps.workspaceId && { runWorkspaceId: deps.workspaceId }),
            ...(dispatchWorkspaceId && { workspaceId: dispatchWorkspaceId }),
          }),
        ),
      ]);

  // The person's own hosted login, only when no plan pays for this run. Choosing the device's own
  // login keeps the run on it, unless the device has none: that choice then only turned a plan down.
  const useHostedLogin =
    !authorizationError &&
    !planCredential &&
    !!hostedCodexLogin &&
    !(choseDeviceLogin && (await hostedCodexLogin.isDeviceSignedIn()));
  const hosted = useHostedLogin
    ? await traceHeteroStage('device codex_hosted_login_issue', hostedCodexLogin.issue)
    : undefined;
  if (hosted && 'error' in hosted) {
    return failHeteroDispatch(
      deps,
      run,
      { detail: hosted.error, message: hosted.error },
      { error: hosted.error, message: hosted.error },
    );
  }
  const runCredential = planCredential ?? hosted?.credential;

  // Fail closed when dispatching a local-proxy credential to a device whose
  // client has not advertised every required runtime capability (including
  // `hetero-brain-egress-proxy-v1` when `egressProxy` is set): an older client
  // would either reject the secret type or silently ignore `egressProxy`.
  const localProxyRuntimes = requiredLocalProxyRuntimesOf(runCredential);
  const localProxySupport =
    !authorizationError && localProxyRuntimes.length > 0
      ? await traceHeteroStage('device local_proxy', () =>
          checkLocalProxySupport(
            (clientKinds) =>
              deviceGateway.readDeviceSystemInfo(
                deps.userId,
                dispatchDeviceId,
                cliDeviceWorkspaceId,
                { clientKinds },
              ),
            localProxyRuntimes,
          ),
        )
      : undefined;

  if (localProxySupport && localProxySupport.kind !== 'supported') {
    const unreachable = localProxySupport.kind === 'unreachable';
    const detail = unreachable
      ? 'The device did not report whether it supports local credential proxy isolation. Please retry in a moment.'
      : 'This device runs a LobeHub CLI too old for local credential proxy isolation. Update the CLI (`lh update`) and retry.';
    log(
      'execAgent: local-proxy run refused, device %s is %s',
      dispatchDeviceId,
      localProxySupport.kind,
    );
    return failHeteroDispatch(
      deps,
      run,
      {
        ...resolveDeviceDispatchError({
          device: boundDevice ?? null,
          isShareVisitor: deps.includeShareVisitor,
          raw: unreachable ? 'DEVICE_OFFLINE' : 'DEVICE_NO_CAPABLE_CLIENT',
          wakeFailure,
        }),
        detail,
        ...(!unreachable && { errorType: ChatErrorType.DeviceClientUnsupported }),
      },
      { error: detail, message: detail },
    );
  }

  const nativeCodex = useHostedLogin
    ? {
        args: ['--codex-app-server'],
        clientKinds: hostedCodexLogin.clientKinds,
        supportsCollaborationMode: hostedCodexLogin.supportsCollaborationMode,
      }
    : codexRuntime.kind === 'native'
      ? codexRuntime
      : undefined;
  if (heteroType === 'codex') onResolvedLiveSteer?.(Boolean(nativeCodex));
  const collaborationMode = forDeviceRuntime(heteroParams.collaborationMode, {
    native: !!nativeCodex,
    supportsCollaborationMode: !!nativeCodex?.supportsCollaborationMode,
  });

  // Anything that touches the run after this instant proves it started.
  const dispatchedAt = new Date();
  // Written alongside the gateway hop, not after it: an Auto run's device reports the account it
  // picked as soon as the process starts, and that report fills in this record.
  const runAccountRecorded = authorizationError
    ? undefined
    : (async () =>
        recordRunAccount(
          deps,
          operationId,
          buildRunAccountRecord({
            deviceId: dispatchDeviceId,
            devicePlan,
            plan: await describePlanAccount(
              { userId: deps.userId, workspaceId: dispatchWorkspaceId },
              planPurchaseId,
              Boolean(planCredential),
            ),
            ...(useHostedLogin && { hostedAccountId: hostedCodexLogin.accountId }),
            scheduledAt: dispatchedAt,
          }),
        ))();
  const result = authorizationError
    ? { error: 'DEVICE_NOT_FOUND', errorData: authorizationError, success: false }
    : await traceHeteroStage('device gateway_dispatch', () =>
        deviceGateway.dispatchAgentRun({
          ...deviceHeteroParams,
          agentId: resolvedAgentId,
          // Only a live client advertising the native protocol receives these wrapper flags.
          args: nativeCodex ? [...(heteroExecArgs ?? []), ...nativeCodex.args] : heteroExecArgs,
          ...(claudeAccountRouting && { claudeAccountRouting }),
          ...(codexAccountRouting && { codexAccountRouting }),
          // A share run stays on the connection that said it denies permission requests.
          clientKinds:
            nativeCodex?.clientKinds ??
            (denySupport?.kind === 'supported' ? denySupport.clientKinds : undefined) ??
            (callerToolsSupport?.kind === 'supported'
              ? callerToolsSupport.clientKinds
              : undefined) ??
            (localProxySupport?.kind === 'supported' ? localProxySupport.clientKinds : undefined),
          collaborationMode,
          ...(credentialTicket && { credentialTicket }),
          cwd: deviceCwd,
          deviceId: dispatchDeviceId,
          resumeFallbackSystemContext: deviceResumeFallbackSystemContext,
          ...(runCredential && { runCredential }),
          systemContext: deviceSystemContext,
          // Route to the workspace pool when this is a workspace device; the
          // operation JWT stays member-scoped (the run belongs to the member).
          workspaceId: dispatchWorkspaceId,
          // Topic scope for device-side heteroIngest/heteroFinish. Distinct
          // from the routing workspace above: a workspace topic on a personal
          // device still has to write back under `deps.workspaceId`.
          ingestWorkspaceId: deps.workspaceId,
        }),
      );
  await runAccountRecorded;
  if (!result.success) {
    // A managed device whose service ended is gone for a reason the buyer can
    // act on (renew), unlike any other unreachable device.
    const unavailable =
      isDeviceNotConnected(result.error) && !deps.includeShareVisitor
        ? await describeUnavailableManagedDevice(
            { userId: deps.userId, workspaceId: dispatchWorkspaceId },
            dispatchDeviceId,
          )
        : undefined;
    const finalize = {
      ...resolveDeviceDispatchError({
        // A refused registry recheck means the row is gone, whatever was read earlier.
        device: authorizationError ? null : (boundDevice ?? null),
        isShareVisitor: deps.includeShareVisitor,
        raw: result.error,
        unavailable,
        wakeFailure,
      }),
      detail: result.error ?? 'Device dispatch failed',
      deviceRoute: {
        deviceId: dispatchDeviceId,
        userId: deps.userId,
        ...(dispatchWorkspaceId ? { workspaceId: dispatchWorkspaceId } : {}),
      },
      errorData: result.errorData,
    };
    const failure = {
      error: result.error,
      errorData: result.errorData,
      message: 'Hetero agent device dispatch failed',
    };

    // A lost ack is not proof the run never started — the device may already
    // be spawning it. Keep the run alive and fail it only if nothing shows up.
    if (!isDeviceResponseTimeout(result.error)) {
      log('execAgent: hetero device dispatch failed: %s', result.error);
      return failHeteroDispatch(deps, run, finalize, failure);
    }

    log('execAgent: hetero device dispatch unconfirmed, awaiting first ingest op=%s', operationId);
    scheduleTimedOutDispatchConfirmation(deps, run, { dispatchedAt, finalize, result: failure });
  }

  // A Stop that landed during the gateway hop may have found no process yet.
  // The device registers the process before it acks, so cancel it now; the
  // stop path already settled the operation, so the route is not recorded.
  if (result.success && (await isStopped?.())) {
    log('execAgent: op=%s stopped during its dispatch, cancelling on the device', operationId);
    await traceHeteroStage('device cancel_stopped_dispatch', () =>
      deviceGateway.executeToolCall(
        { deviceId: dispatchDeviceId, userId: deps.userId, workspaceId: dispatchWorkspaceId },
        {
          apiName: 'cancelHeteroTask',
          arguments: JSON.stringify({ signal: 'SIGINT', taskId: operationId }),
          identifier: 'cancelHeteroTask',
        },
        10_000,
      ),
    ).catch((err) => log('execAgent: cancelling a stopped dispatch failed: %O', err));
    return undefined;
  }

  // Local CLI hetero agents dispatch to a device just like remote platform
  // agents, so persist the device route once the dispatch is accepted (or may
  // have been, after a timeout).
  // interruptTask uses these fields to find and stop the native process.
  try {
    const patched = await traceHeteroStage('device patch_running_operation', () =>
      deps.topicModel.patchRunningOperation(topicId, operationId, {
        deviceId: dispatchDeviceId,
        deviceWorkspaceId: dispatchWorkspaceId,
        heteroType,
        ...(heteroType === 'codex' && {
          liveSteer: Boolean(nativeCodex),
          steerScope: {
            ...(heterogeneousProvider?.authMode && { authMode: heterogeneousProvider.authMode }),
            codexAppServer: useHostedLogin ? true : Boolean(codexRuntime.appServerLabEnabled),
          },
        }),
      }),
    );
    // A background sub-agent outlives its parent's marker; keep the route
    // where a later Stop can still find it.
    if (dispatchDeviceId) {
      await recordHeteroDeviceRoute(deps, operationId, {
        // Which app and version on the device runs this turn, for diagnosis.
        ...('connection' in result && result.connection ? { connection: result.connection } : {}),
        deviceId: dispatchDeviceId,
        deviceUserId: deps.userId,
        deviceWorkspaceId: dispatchWorkspaceId,
        heteroType,
      });
    }
    log(
      'execAgent: patch runningOperation device info=%s deviceId=%s heteroType=%s op=%s',
      patched,
      dispatchDeviceId,
      heteroType,
      operationId,
    );
  } catch (err) {
    log('execAgent: failed to patch runningOperation with device info: %O', err);
  }

  return undefined;
};

/** Whether the run settled (stopped, failed) before a dispatch run after the response. */
const isRunStopped = async (deps: HeteroDispatchDeps, run: HeteroRun) =>
  !(await new AgentOperationModel(deps.db, deps.userId, deps.workspaceId).isRunningOnTopic(
    run.operationId,
    run.topicId,
  ));

/** Off the request path nothing else would settle the run, so a throw is its error. */
const failDispatchAfterResponse = async (
  deps: HeteroDispatchDeps,
  run: HeteroRun,
  deviceId: string,
  error: unknown,
  label: string,
) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[HeteroDispatch] ${label}`, {
    deviceId,
    error: message,
    operationId: run.operationId,
  });
  await failHeteroDispatch(
    deps,
    run,
    { detail: message, message: 'Hetero agent device dispatch failed' },
    { error: message, message: 'Hetero agent device dispatch failed' },
  );
};

/**
 * Dispatch to an online device after the response (`agent_deferred_hetero_dispatch`).
 *
 * The run is already durable and its marker names the device, so the client can
 * stop it and render it as soon as `execAgent` returns; only the device steps
 * (Codex runtime, working directory, account routing, the registry recheck and
 * the gateway hop) move off the send. A refused dispatch settles through
 * `failHeteroDispatch` exactly like an immediate one: the error lands on the
 * assistant message and the run's stream closes. A run stopped before the
 * gateway hop is not dispatched, and one stopped during it is cancelled on
 * the device (see `isStopped` on `dispatchToCliDevice`).
 */
export const deferCliDeviceDispatch = (
  deps: HeteroDispatchDeps,
  run: HeteroRun,
  params: CliDispatchParams & { heteroPlan: Extract<CliDispatchPlan, { kind: 'device' }> },
): void => {
  const { deviceId } = params.heteroPlan;
  afterUnscoped(() =>
    traceHeteroStage('deferred_device_dispatch', async () => {
      try {
        if (await isRunStopped(deps, run)) {
          log('execAgent: op=%s settled before its deferred dispatch, skipping', run.operationId);
          return;
        }
        await dispatchToCliDevice(deps, run, {
          ...params,
          isStopped: () => isRunStopped(deps, run),
        });
      } catch (error) {
        await failDispatchAfterResponse(
          deps,
          run,
          deviceId,
          error,
          'Deferred device dispatch failed',
        );
      }
    }),
  );
};

/**
 * Wake a managed cloud device, then dispatch to it once it is online.
 *
 * The wake request is sent before the response. The wait (see
 * `waitForManagedDeviceOnline`) and the dispatch run after the response, like
 * the timed-out dispatch confirmation. If the device does not come online in
 * time, the dispatch still runs. The gateway refuses it as offline, and the
 * existing offline handling (the device error on the run, the goal's device
 * wait) takes over. A run stopped during the wait is not dispatched.
 *
 * If the provider refuses the wake, the device will not come online. The run
 * then dispatches at once, with no wait, and the offline handling takes over
 * as for any offline device.
 *
 * Returns `undefined` after an accepted wake: the run counts as started. A
 * later failure settles it through the same path as an immediate dispatch
 * failure.
 */
export const dispatchToWakingCliDevice = async (
  deps: HeteroDispatchDeps,
  run: HeteroRun,
  params: Omit<CliDispatchParams, 'heteroPlan'> & {
    device: ManagedDeviceTarget;
    heteroPlan: Extract<ExecutionPlan, { kind: 'device-wakeable' }>;
  },
): Promise<ExecAgentResult | undefined> => {
  const { device, heteroPlan, ...dispatchParams } = params;

  const devicePlan = {
    deviceId: heteroPlan.deviceId,
    kind: 'device' as const,
    target: heteroPlan.target,
  };

  const wakeFailure = await traceHeteroStage('wake_device', () =>
    wakeManagedDeviceOrReason(deps.userId, device, { source: 'hetero_dispatch' }),
  );
  if (wakeFailure) {
    log(
      'execAgent: wake of managed device %s failed (%s), dispatching op=%s now',
      heteroPlan.deviceId,
      wakeFailure,
      run.operationId,
    );
    return dispatchToCliDevice(deps, run, {
      ...dispatchParams,
      heteroPlan: devicePlan,
      wakeFailure,
    });
  }

  // Mark the operation as awaiting managed-device wake BEFORE returning the HTTP
  // response so a user Stop can settle immediately and Channel/Lobot runProgress
  // can surface waking status uniformly across all clients.
  try {
    await deps.topicModel.patchRunningOperation(run.topicId, run.operationId, {
      pendingWake: true,
    });
  } catch (err) {
    log('execAgent: failed to mark runningOperation pendingWake: %O', err);
  }

  const isStopped = () => isRunStopped(deps, run);

  const dispatchWhenOnline = async () => {
    try {
      const online = await waitForManagedDeviceOnline(deps.userId, device, {
        shouldStop: isStopped,
        source: 'hetero_dispatch',
      });
      if (await isStopped()) {
        log(
          'execAgent: op=%s settled while its managed device woke, not dispatching',
          run.operationId,
        );
        return;
      }
      try {
        await deps.topicModel.patchRunningOperation(run.topicId, run.operationId, {
          pendingWake: false,
        });
      } catch (err) {
        log('execAgent: failed to clear pendingWake before device dispatch: %O', err);
      }
      log(
        'execAgent: managed device %s online=%s, dispatching op=%s',
        heteroPlan.deviceId,
        online,
        run.operationId,
      );
      await dispatchToCliDevice(deps, run, {
        ...dispatchParams,
        heteroPlan: devicePlan,
        isStopped,
        ...(!online && { wakeFailure: 'timeout' as const }),
      });
    } catch (error) {
      await failDispatchAfterResponse(
        deps,
        run,
        heteroPlan.deviceId,
        error,
        'Dispatch to a woken managed device failed',
      );
    }
  };

  afterUnscoped(dispatchWhenOnline);
  return undefined;
};
