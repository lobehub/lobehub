'use client';

import { isWakeableManagedDevice } from '@lobechat/types';
import { confirmModal, toast } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import AccountPoolDeviceChip from '@/business/client/accountPool/AccountPoolDeviceChip';
import { useAccountPoolRouting } from '@/business/client/accountPool/useAccountPoolRouting';
import { useSelectExecutionTarget } from '@/features/ChatInput/hooks/useSelectExecutionTarget';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useEffectiveAgencyConfig } from '@/hooks/useEffectiveAgencyConfig';
import { deviceService } from '@/services/device';
import { useChatStore } from '@/store/chat';
import { topicSelectors } from '@/store/chat/selectors';
import { useDeviceList } from '@/store/device/useDeviceList';
import { useProjectDirectories, useProjectDirectoryStore } from '@/store/projectWorkingDirectory';

import { useTopicId } from '../hooks/useTopicId';
import { type DeviceSwitcherPlacement } from './deviceSwitcherPlacement';
import HeteroDeviceSwitcher from './HeteroDeviceSwitcher';
import ProjectDeviceSwitcher from './ProjectDeviceSwitcher';
import { type ProjectDeviceTarget } from './projectDeviceTargets';
import { wakeManagedDeviceAndWait } from './reconnectDevice';
import { showManagedDeviceWakeError } from './showManagedDeviceWakeError';
import { useBlankProjectAuto } from './useBlankProjectAuto';
import {
  useActiveProjectDirectoryTopicId,
  useProjectTopicDirectory,
  useStagedProjectDirectory,
  useStagedProjectDirectoryId,
} from './useProjectTopicDirectory';

interface DeviceSwitcherProps {
  agentId: string;
  /** Where the menu opens; above the chip by default, as under a chat input. */
  placement?: DeviceSwitcherPlacement;
}

/** A project-directory topic moves to another device's directory once confirmed. */
const ProjectTopicDeviceSwitcher = ({
  agentId,
  placement,
  topicId,
}: DeviceSwitcherProps & { topicId: string }) => {
  const { t } = useTranslation('chat');
  const navigate = useWorkspaceAwareNavigate();
  const { directories, directoryId } = useProjectTopicDirectory(topicId);
  const moveTopic = useProjectDirectoryStore((s) => s.moveTopic);
  const refreshTopic = useChatStore((s) => s.refreshTopic);
  const { mutate: refreshDevices } = useDeviceList();

  const handleSelect = ({ device, directory, label }: ProjectDeviceTarget) => {
    confirmModal({
      cancelText: t('cancel', { ns: 'common' }),
      content: t('heteroAgent.executionTarget.switchProjectTopic.content', {
        device: label,
        directory: directory.name,
      }),
      okText: t('heteroAgent.executionTarget.switchTopic.ok'),
      onOk: async () => {
        if (device && isWakeableManagedDevice(device)) {
          try {
            const outcome = await wakeManagedDeviceAndWait(device, {
              refreshDevices: async () =>
                (await refreshDevices())?.filter((d) => d.scope === device.scope),
              wakeManagedDevice: (input) => deviceService.wakeManagedDevice(input),
            });
            if (outcome !== 'connected') {
              toast.info(t('workingDirectory.deviceWakeSlow', { ns: 'device' }));
              return;
            }
          } catch (error) {
            showManagedDeviceWakeError(error, t, navigate);
            return;
          }
        }
        try {
          await moveTopic({ directoryId: directory.id, topicId });
          await refreshTopic();
        } catch (error) {
          toast.error((error as Error).message);
        }
      },
      title: t('heteroAgent.executionTarget.switchTopic.title'),
    });
  };

  return (
    <ProjectDeviceSwitcher
      activeTag={t('heteroAgent.executionTarget.topicTag')}
      agentId={agentId}
      directories={directories}
      directoryId={directoryId}
      placement={placement}
      // A conversation bound to a folder keeps a folder: moving it to the
      // sandbox is not something a started conversation can do.
      sandbox={{ active: false }}
      onSelect={handleSelect}
    />
  );
};

/**
 * The project a conversation without a folder belongs to: its topic's, or its
 * blank draft's. A started one that already ran on a machine — an agent on
 * its own device, in its own working directory — is not a sandbox
 * conversation: it keeps the general picker, which shows that machine.
 */
const useProjectWithoutFolder = (agentId: string) => {
  const topicId = useTopicId();
  const topicProjectId = useChatStore((s) => {
    if (!topicId) return undefined;
    const topic = topicSelectors.getTopicById(topicId)(s);
    if (!topic?.projectId || topic.projectWorkingDirectoryId) return undefined;
    return topic.metadata?.boundDeviceId ? undefined : topic.projectId;
  });
  const draftProjectId = useChatStore((s) => {
    const pending = s.pendingNewTopicDirectory;
    return !topicId && pending?.agentId === agentId && 'projectId' in pending
      ? pending.projectId
      : undefined;
  });
  if (topicProjectId) return { projectId: topicProjectId, started: true };
  if (draftProjectId) return { projectId: draftProjectId, started: false };
  return undefined;
};

/**
 * A project conversation in the cloud sandbox. A blank one can still move to
 * one of the project's folders — it is only restaged there — while a started
 * one stays in the sandbox it began in.
 */
const ProjectSandboxSwitcher = ({
  agentId,
  placement,
  projectId,
  started,
}: DeviceSwitcherProps & {
  projectId: string;
  started: boolean;
}) => {
  useProjectDirectoryStore((s) => s.useFetchDirectories)(projectId);
  const directories = useProjectDirectories(projectId);
  const selectExecutionTarget = useSelectExecutionTarget(agentId);
  // Only a blank conversation can still let the project's order decide.
  const auto = useBlankProjectAuto(agentId, started ? undefined : projectId);

  return (
    <ProjectDeviceSwitcher
      agentId={agentId}
      auto={auto}
      directories={directories}
      placement={placement}
      projectId={projectId}
      sandbox={{
        active: true,
        // Leaving the automatic choice for the sandbox it already sits in is a
        // hand pick like any other: it sets the agent's target, as picking the
        // sandbox from a folder draft does.
        onSelect: auto
          ? () => {
              useChatStore.getState().setPendingNewTopicDirectory({ agentId, projectId });
              void selectExecutionTarget('sandbox');
            }
          : undefined,
      }}
      onSelect={
        started
          ? undefined
          : ({ directory }) =>
              useChatStore
                .getState()
                .setPendingNewTopicDirectory({ agentId, projectWorkingDirectoryId: directory.id })
      }
    />
  );
};

/**
 * A blank conversation staged in a project directory has nothing persisted
 * yet, so switching devices just restages it in that device's directory.
 */
const StagedProjectDeviceSwitcher = ({ agentId, placement }: DeviceSwitcherProps) => {
  const { directories, directoryId } = useStagedProjectDirectory(agentId);
  const selectExecutionTarget = useSelectExecutionTarget(agentId);
  const projectId = directories.find((d) => d.id === directoryId)?.projectId;
  const auto = useBlankProjectAuto(agentId, projectId);

  return (
    <ProjectDeviceSwitcher
      agentId={agentId}
      auto={auto}
      directories={directories}
      directoryId={directoryId}
      placement={placement}
      projectId={projectId}
      sandbox={{
        active: false,
        // Restaged on the project alone, in the cloud sandbox: the first send
        // starts it there with the project's environment.
        onSelect: projectId
          ? () => {
              useChatStore.getState().setPendingNewTopicDirectory({ agentId, projectId });
              void selectExecutionTarget('sandbox');
            }
          : undefined,
      }}
      onSelect={({ directory }) =>
        useChatStore
          .getState()
          .setPendingNewTopicDirectory({ agentId, projectWorkingDirectoryId: directory.id })
      }
    />
  );
};

/**
 * An agent an account pool places gets no device pick: each run goes to a device signed in to the
 * pool account it is given, so a picked device would be shown and then not used.
 */
const AgentDeviceSwitcher = ({ agentId, placement }: DeviceSwitcherProps) => {
  const topicId = useTopicId();
  const { agencyConfig } = useEffectiveAgencyConfig(agentId, { topicId });
  const { routed } = useAccountPoolRouting(agencyConfig);

  if (routed) return <AccountPoolDeviceChip agentId={agentId} placement={placement} />;
  return <HeteroDeviceSwitcher agentId={agentId} placement={placement} />;
};

/**
 * The execution-device control for whichever conversation is open. A project
 * conversation — in one of its folders or in the cloud sandbox, started or
 * still blank — only chooses among the project's own execution environments;
 * everything else gets the general execution-target picker. Every bar that shows a device control mounts this,
 * so no surface can fall back to the general picker for a project topic.
 */
const DeviceSwitcher = ({ agentId, placement }: DeviceSwitcherProps) => {
  const projectTopicId = useActiveProjectDirectoryTopicId();
  const stagedDirectoryId = useStagedProjectDirectoryId(agentId);
  const sandboxProject = useProjectWithoutFolder(agentId);

  if (projectTopicId)
    return (
      <ProjectTopicDeviceSwitcher
        agentId={agentId}
        placement={placement}
        topicId={projectTopicId}
      />
    );
  if (stagedDirectoryId)
    return <StagedProjectDeviceSwitcher agentId={agentId} placement={placement} />;
  if (sandboxProject)
    return (
      <ProjectSandboxSwitcher
        agentId={agentId}
        placement={placement}
        projectId={sandboxProject.projectId}
        started={sandboxProject.started}
      />
    );
  return <AgentDeviceSwitcher agentId={agentId} placement={placement} />;
};

export default DeviceSwitcher;
