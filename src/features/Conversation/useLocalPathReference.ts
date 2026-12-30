import { LocalSystemIdentifier } from '@lobechat/builtin-tool-local-system';
import { isDesktop } from '@lobechat/const';
import { useCallback } from 'react';

import type { DroppedLocalPath, FolderUnsupportedReason } from '@/components/DragUploadZone';
import { insertLocalPathTags } from '@/features/ChatInput/InputEditor/insertLocalFileTags';
import {
  canExecutionTargetReadLocalPaths,
  resolveExecutionTarget,
} from '@/helpers/executionTarget';
import { useIsGatewayModeEnabled } from '@/helpers/gatewayMode';
import { useEffectiveAgencyConfig } from '@/hooks/useEffectiveAgencyConfig';
import { useEffectiveWorkingDirectory } from '@/hooks/useEffectiveWorkingDirectory';
import { useLocalMachineDeviceIds } from '@/hooks/useLocalMachineDeviceIds';
import { useAgentStore } from '@/store/agent';
import { agentByIdSelectors, chatConfigByIdSelectors } from '@/store/agent/selectors';
import { useChatStore } from '@/store/chat';
import {
  type AgentRuntimeType,
  selectRuntimeType,
} from '@/store/chat/slices/agentRun/actions/dispatch/agentDispatcher';
import { deviceSelectors, useDeviceStore } from '@/store/device';
import { useElectronStore } from '@/store/electron';

/**
 * Whether a run of this agent is offered a tool that reads local files. Heterogeneous agents bring
 * their own. Otherwise `lobe-local-system` must survive the tool mode: chat mode never includes it
 * and custom mode only when pinned, so a `<localFile>` tag there would replace an upload with a
 * path the model cannot open.
 */
export const canReadLocalFileReferences = ({
  isHeterogeneous,
  isLocalSystemEnabled,
  pinnedPluginIds,
  toolMode,
}: {
  isHeterogeneous: boolean;
  isLocalSystemEnabled: boolean;
  pinnedPluginIds: string[];
  toolMode: 'agent' | 'chat' | 'custom';
}) => {
  if (isHeterogeneous) return true;
  if (!isLocalSystemEnabled) return false;
  if (toolMode === 'agent') return true;
  return toolMode === 'custom' && pinnedPluginIds.includes(LocalSystemIdentifier);
};

/**
 * Whether the run can reach this machine's filesystem right now. An in-process
 * run (`hetero` CLI spawn, `client` runtime) reads the desktop's disk directly.
 * A `gateway` run executes on the server, which reaches this machine only through
 * the device gateway: while the user has switched it off (or it dropped), the
 * agent gets a path it cannot open, so the drop must upload the file instead.
 * `undefined` = the runtime config is invalid and the run cannot start.
 */
export const canRuntimeReachLocalMachine = ({
  boundDeviceOnline = false,
  gatewayConnected,
  runtime,
}: {
  boundDeviceOnline?: boolean;
  gatewayConnected: boolean;
  runtime: AgentRuntimeType | undefined;
}) => {
  if (!runtime) return false;
  return runtime !== 'gateway' || gatewayConnected || boundDeviceOnline;
};

/**
 * Whether `<localFile>` path references can be inserted without a pre-selected
 * working directory. Heterogeneous agents (including Brain-Hand Claude Code
 * runs routed through the device gateway back to this Desktop) read absolute
 * `<localFile path="..." />` paths directly, so dragging a local file or folder
 * into a fresh Desktop chat does not force a full cloud upload.
 */
export const hasLocalPathReferenceScope = ({
  isHeterogeneous,
  workingDirectory,
}: {
  isHeterogeneous: boolean;
  workingDirectory?: string | null;
}) => isHeterogeneous || !!workingDirectory;

const resolveRuntime = (ctx: Parameters<typeof selectRuntimeType>[0]) => {
  try {
    return selectRuntimeType(ctx);
  } catch {
    return undefined;
  }
};

/**
 * Whether a drag-dropped local path should become a `<localFile>` reference for
 * this agent's next run, plus the insert handler for the drop zone.
 *
 * A dropped path only makes sense when THIS run executes somewhere that can
 * read this machine's filesystem. Resolve the effective execution target
 * (member override + workspace coercion included) instead of trusting
 * "hetero / local-system" alone — a Claude Code agent whose run lands in the
 * cloud sandbox must fall back to attachment upload, or the agent receives a
 * `/Users/...` path that does not exist in its container.
 */
export const useLocalPathReference = (agentId: string, topicId?: string | null) => {
  const isHeterogeneous = useAgentStore(agentByIdSelectors.isAgentHeterogeneousById(agentId));
  const isLocalSystemEnabled = useAgentStore(
    chatConfigByIdSelectors.isLocalSystemEnabledById(agentId),
  );
  const toolMode = useAgentStore(chatConfigByIdSelectors.getToolModeById(agentId));
  const pinnedPluginIds = useAgentStore(agentByIdSelectors.getAgentPluginsById(agentId));
  const workingDirectory = useEffectiveWorkingDirectory(agentId, { topicId });
  const { agencyConfig, workspaceScoped } = useEffectiveAgencyConfig(agentId, { topicId });
  // Match both this desktop's personal deviceId and its active workspace
  // deviceId (`lh connect --workspace` or desktop share enrolls a separate id
  // per workspace for the same physical machine).
  const localMachineDeviceIds = useLocalMachineDeviceIds();
  const gatewayConnected = useElectronStore((s) => s.gatewayConnectionStatus === 'connected');
  const isGatewayMode = useIsGatewayModeEnabled(agentId);
  const isWorkspaceAgent = useAgentStore((s) => !!s.agentMap[agentId]?.workspaceId);
  const executionTarget = resolveExecutionTarget(agencyConfig, {
    clientExecutionAvailable: isDesktop,
    isHetero: isHeterogeneous,
    workspaceScoped,
  });
  const canTargetReadLocalPaths = canExecutionTargetReadLocalPaths(
    executionTarget,
    agencyConfig,
    localMachineDeviceIds,
  );
  const boundDeviceId = agencyConfig?.boundDeviceId;
  const boundDeviceOnline = useDeviceStore((s) =>
    executionTarget === 'device' && !!boundDeviceId && canTargetReadLocalPaths
      ? deviceSelectors
          .deviceList(s)
          .some((device) => device.deviceId === boundDeviceId && !!device.online)
      : false,
  );
  const enableLocalPathReference =
    isDesktop &&
    hasLocalPathReferenceScope({ isHeterogeneous, workingDirectory }) &&
    canReadLocalFileReferences({
      isHeterogeneous,
      isLocalSystemEnabled,
      pinnedPluginIds,
      toolMode,
    }) &&
    canTargetReadLocalPaths &&
    canRuntimeReachLocalMachine({
      boundDeviceOnline,
      gatewayConnected,
      runtime: resolveRuntime({
        boundDeviceId: agencyConfig?.boundDeviceId,
        executionTarget: agencyConfig?.executionTarget,
        heterogeneousProvider: agencyConfig?.heterogeneousProvider,
        isGatewayMode,
        isWorkspaceAgent,
        workspaceScoped,
      }),
    });

  const folderUnsupportedReason: FolderUnsupportedReason | undefined =
    isDesktop && !enableLocalPathReference && !canTargetReadLocalPaths
      ? 'remote-target'
      : undefined;

  const handleLocalPaths = useCallback((paths: DroppedLocalPath[]) => {
    const editor = useChatStore.getState().mainInputEditor?.instance;
    if (!editor) return;
    insertLocalPathTags(editor, paths);
  }, []);

  return { enableLocalPathReference, folderUnsupportedReason, handleLocalPaths };
};
