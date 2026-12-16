import type { ChatTopicMetadata, DeviceExecutionTarget } from '@lobechat/types';
import { confirmModal, toast } from '@lobehub/ui';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import type { useSelectExecutionTarget } from '@/features/ChatInput/hooks/useSelectExecutionTarget';
import { resolveTargetDeviceId } from '@/helpers/agentWorkingDirectory';
import { getTopicBoundDeviceId, isTopicDeviceUnknown } from '@/helpers/executionTarget';
import { useEffectiveAgencyConfig } from '@/hooks/useEffectiveAgencyConfig';
import { useEffectiveWorkingDirectory } from '@/hooks/useEffectiveWorkingDirectory';
import { localFileService } from '@/services/electron/localFileService';
import { topicService } from '@/services/topic';
import { getAgentStoreState, useAgentStore } from '@/store/agent';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { getElectronStoreState } from '@/store/electron';

import { moveTopicToTarget } from './moveTopicToTarget';
import { buildTopicMachineMovePatch } from './topicMachineMovePatch';
import { useCommitWorkingDirectory } from './useCommitWorkingDirectory';

interface TargetDevice {
  deviceId: string;
  friendlyName?: string | null;
  hostname?: string | null;
}

interface UseTopicAwareTargetSelectOptions {
  agentId: string;
  /** This desktop's own gateway device id, when known. */
  currentDeviceId?: string;
  devices?: TargetDevice[];
  selectExecutionTarget: ReturnType<typeof useSelectExecutionTarget>;
  /** The composer's own topic (see `useTopicId`); `null` when it has none. */
  topicId: string | null;
}

/**
 * Targets that name no machine. Leaving one of them for a machine always
 * counts as a switch.
 */
const NO_MACHINE_TARGETS = new Set<DeviceExecutionTarget>(['auto', 'none', 'sandbox']);

/**
 * Pick an execution target for the agent while honouring the composer topic's
 * machine binding: a topic that already ran on another machine is moved only
 * after confirmation. The move takes the cwd and CLI session that only hold on
 * the old machine out of the live fields and stashes them, so the first run on
 * the new machine restores the context (see `buildTopicMachineMovePatch`).
 * Until that run, moving again needs no confirmation, and moving back puts the
 * stash back as it was.
 *
 * In a new conversation (no topic yet), switching machines starts with no
 * working directory: a path picked earlier — on the old machine, or on the new
 * one some time ago — is not what the user just chose, so the directory chip
 * returns to "Not selected" until they pick one there. An existing topic keeps
 * the move-with-confirmation rules above.
 */
export const useTopicAwareTargetSelect = ({
  agentId,
  currentDeviceId,
  devices,
  selectExecutionTarget,
  topicId,
}: UseTopicAwareTargetSelectOptions) => {
  const { t } = useTranslation('chat');

  // `homeFallback: false` on purpose — this must reflect whether the user has
  // actually chosen a directory, not the runtime's convenience fallback.
  const configuredWorkingDirectory = useEffectiveWorkingDirectory(agentId, {
    homeFallback: false,
    topicId,
  });
  const { commit: commitWorkingDirectory } = useCommitWorkingDirectory(agentId, topicId);
  const updateAgentConfigById = useAgentStore((s) => s.updateAgentConfigById);
  const updateAgentRuntimeEnvConfigById = useAgentStore((s) => s.updateAgentRuntimeEnvConfigById);

  // The machine the directory chip currently resolves its cwd against — the
  // same resolution the picker uses, so "switched" means the chip's machine
  // changed.
  const { agencyConfig: effectiveAgencyConfig, workspaceScoped } = useEffectiveAgencyConfig(
    agentId,
    { topicId },
  );
  const storedTarget = effectiveAgencyConfig?.executionTarget;
  const shownMachineId =
    storedTarget && NO_MACHINE_TARGETS.has(storedTarget)
      ? undefined
      : resolveTargetDeviceId(effectiveAgencyConfig, currentDeviceId, { workspaceScoped });

  /**
   * Drop the agent-level directory a new conversation on this machine would
   * otherwise inherit: its remembered per-device pick and the legacy per-agent
   * value.
   */
  const clearInheritedWorkingDirectory = useCallback(
    async (machineId: string) => {
      const agentState = getAgentStoreState();
      const remembered =
        agentState.agentMap[agentId]?.agencyConfig?.workingDirByDevice?.[machineId];
      if (remembered) {
        await updateAgentConfigById(
          agentId,
          { agencyConfig: { workingDirByDevice: { [machineId]: undefined } } },
          { replaceWorkingDirDeviceIds: [machineId] },
        );
      }
      if (agentState.localAgentWorkingDirectoryMap[agentId]) {
        await updateAgentRuntimeEnvConfigById(agentId, { workingDirectory: undefined });
      }
    },
    [agentId, updateAgentConfigById, updateAgentRuntimeEnvConfigById],
  );

  /**
   * Give a sandboxed agent somewhere to work when the user has not picked a
   * directory yet.
   *
   * The fence is scoped to the working directory, so without one the run is
   * refused — a first use that fails on a requirement the picker never
   * mentioned. Rather than fence a directory nobody chose *silently*, the
   * default is written into the same setting the chip reads, so the answer to
   * "where is this running?" stays visible and changeable.
   */
  // `force`: the caller just cleared the directory, which this closure cannot
  // see yet.
  const ensureSandboxWorkingDirectory = useCallback(
    async (force = false) => {
      if (configuredWorkingDirectory && !force) return;

      const { path } = await localFileService.ensureSandboxWorkspace({ agentId });
      // Leave it unset if the directory could not be created: pointing the fence
      // at a path that does not exist would fail later and less clearly.
      //
      // `localTarget` because the sandbox pick is about to make `local` the
      // target: the config still describes the previous one here, so without it a
      // workspace member's first pick would file the path against the shared
      // target (or nowhere) and the very next command would refuse again.
      if (path) await commitWorkingDirectory({ path }, { localTarget: true });
    },
    [agentId, commitWorkingDirectory, configuredWorkingDirectory],
  );

  // The machine the open topic already ran on. Its cwd and CLI session live
  // there, so the picker shows it (tagged) instead of the agent default, and
  // moving the topic elsewhere is an explicit, confirmed re-pin.
  const topicDeviceId = useChatStore((s) =>
    getTopicBoundDeviceId(topicId ? topicSelectors.getTopicById(topicId)(s) : undefined, agentId),
  );
  const updateTopicMetadata = useChatStore((s) => s.updateTopicMetadata);

  const selectTarget = useCallback(
    async (
      target: DeviceExecutionTarget,
      deviceId?: string,
      localSandbox?: boolean,
      // Runs once the target is saved — and, for a topic on another machine,
      // only once the move is confirmed — so a cancelled switch changes nothing.
      afterApply?: () => Promise<void>,
    ) => {
      const nextMachineId =
        target === 'device' ? deviceId : target === 'local' ? currentDeviceId : undefined;
      // `local` before this desktop's id resolved cannot say which machine it
      // is — leave the topic pin alone rather than unbinding it.
      const machineKnown = target !== 'local' || !!currentDeviceId;
      const cached = topicId
        ? topicSelectors.getTopicById(topicId)(useChatStore.getState())
        : undefined;
      let topic = cached;
      // A turn can bind the topic on the server before the composer sees the pin.
      if (topicId && machineKnown && !getTopicBoundDeviceId(cached, agentId)) {
        const fresh = await topicService.getTopicDetail(topicId).catch(() => null);
        if (!fresh) {
          toast.error(t('saveAgentConfigFail', { ns: 'common' }));
          return;
        }
        topic = fresh;
      }
      const boundDeviceId = getTopicBoundDeviceId(topic, agentId);
      // Only a new conversation: an existing topic's directory follows the
      // topic rules below.
      const clearsDirectory = !topicId && !!nextMachineId && nextMachineId !== shownMachineId;

      const apply = async () => {
        // A switch empties the directory first, so the sandbox default below
        // is written into the cleared slot rather than skipped for the old path.
        if (localSandbox && !clearsDirectory) await ensureSandboxWorkingDirectory();
        const saved = await selectExecutionTarget(target, deviceId, { localSandbox });
        if (saved && clearsDirectory && nextMachineId) {
          await clearInheritedWorkingDirectory(nextMachineId);
          if (localSandbox) await ensureSandboxWorkingDirectory(true);
        }
        return saved;
      };
      const move = async (id: string) => {
        const result = await moveTopicToTarget({
          afterRepin: localSandbox ? () => ensureSandboxWorkingDirectory(true) : undefined,
          repinTopic: () => {
            const current = topicSelectors.getTopicById(id)(useChatStore.getState())?.metadata;
            // Apply only edits since lookup, so unrelated reports cannot drop
            // a server-only session or restore stale fields from the cache.
            const before = cached?.metadata;
            const metadata = { ...topic?.metadata };
            const keys = Object.keys({ ...before, ...current }) as (keyof ChatTopicMetadata)[];
            for (const key of keys) {
              if (current?.[key] !== before?.[key]) {
                Object.assign(metadata, { [key]: current?.[key] });
              }
            }
            return updateTopicMetadata(
              id,
              buildTopicMachineMovePatch(metadata, boundDeviceId, nextMachineId),
            );
          },
          saveTarget: () => selectExecutionTarget(target, deviceId, { localSandbox }),
        });
        // A refused/failed target save already toasted inside the hook.
        if (result === 'topic-not-saved') toast.error(t('saveAgentConfigFail', { ns: 'common' }));
        if (result === 'moved') await afterApply?.();
      };

      // Nothing ran where a moved topic now sits, so moving it on (or back to
      // its session's machine) loses nothing and asks nothing.
      if (
        topicId &&
        topic?.metadata?.heteroSessionCarryover &&
        machineKnown &&
        nextMachineId !== boundDeviceId
      ) {
        await move(topicId);
        return;
      }

      if (!topicId || !boundDeviceId || !machineKnown || nextMachineId === boundDeviceId) {
        const saved = await apply();
        if (saved) await afterApply?.();
        // A topic whose cwd never recorded its machine: this pick is the user
        // naming it, so pin it — nothing on another machine is left behind.
        // Only once the target saved, or topic and agent would disagree; and
        // `local` pins the stable id, since `currentDeviceId` may still be the
        // pre-connect fallback.
        if (saved && topicId && machineKnown && isTopicDeviceUnknown(topic, agentId, undefined)) {
          const pinId =
            target === 'local'
              ? await getElectronStoreState().resolveGatewayDeviceId()
              : nextMachineId;
          if (pinId) await updateTopicMetadata(topicId, { boundDeviceId: pinId });
        }
        return;
      }

      const topicDevice = devices?.find((d) => d.deviceId === boundDeviceId);
      confirmModal({
        cancelText: t('cancel', { ns: 'common' }),
        content: t('heteroAgent.executionTarget.switchTopic.content', {
          name:
            boundDeviceId === currentDeviceId
              ? t('heteroAgent.executionTarget.local')
              : (topicDevice?.friendlyName ??
                topicDevice?.hostname ??
                t('heteroAgent.executionTarget.unknownDevice')),
        }),
        okText: t('heteroAgent.executionTarget.switchTopic.ok'),
        onOk: () => move(topicId),
        title: t('heteroAgent.executionTarget.switchTopic.title'),
      });
    },
    [
      agentId,
      clearInheritedWorkingDirectory,
      currentDeviceId,
      devices,
      ensureSandboxWorkingDirectory,
      selectExecutionTarget,
      shownMachineId,
      t,
      topicId,
      updateTopicMetadata,
    ],
  );

  return { selectTarget, topicDeviceId };
};
