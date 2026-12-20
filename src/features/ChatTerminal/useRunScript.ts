import { isDesktop } from '@lobechat/const';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { resolveTargetDeviceId } from '@/helpers/agentWorkingDirectory';
import { useEffectiveAgencyConfig } from '@/hooks/useEffectiveAgencyConfig';
import { useEffectiveWorkingDirectory } from '@/hooks/useEffectiveWorkingDirectory';
import { useChatStore } from '@/store/chat';
import { canHostTerminal, useDeviceList } from '@/store/device';
import { useElectronStore } from '@/store/electron';
import { useGlobalStore } from '@/store/global';

import { scriptInput } from './script';
import { useChatTerminalStore } from './store';
import { resolveTerminalCwd, terminalRoute } from './targetOptions';

interface Props {
  language: string;
  onClose: () => void;
  script: string;
}

export const useRunScript = ({ language, onClose, script }: Props) => {
  const { t } = useTranslation('chat');
  const agentId = useChatStore((s) => s.activeAgentId);
  const {
    agencyConfig,
    deviceEngine: engine,
    workspaceScoped,
    isPreferenceLoading,
    topicDeviceUnknown,
  } = useEffectiveAgencyConfig(agentId);
  const [deviceId, setDeviceId] = useState<string>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const {
    data: devices = [],
    mutate,
    isLoading,
  } = useDeviceList(isDesktop ? undefined : { engine, refreshInterval: 5000 });
  const targets = devices.filter((d) => d.deviceId && d.ownedByCaller && canHostTerminal(d));
  const target = isDesktop ? undefined : targets.find((d) => d.deviceId === deviceId);
  const currentDeviceId = useElectronStore((s) => s.gatewayDeviceInfo?.deviceId);
  const workingDirectory = useEffectiveWorkingDirectory(agentId);
  const defaultCwd =
    resolveTerminalCwd({
      deviceDefaultCwd: target?.defaultCwd,
      terminalDeviceId: isDesktop ? currentDeviceId : target?.deviceId,
      workingDirectory: topicDeviceUnknown ? undefined : workingDirectory,
      workingDirectoryDeviceId: resolveTargetDeviceId(agencyConfig, currentDeviceId, {
        workspaceScoped,
      }),
    }) ||
    target?.defaultCwd ||
    undefined;
  const [directory, setDirectory] = useState<string | null>();
  const cwd =
    !isDesktop && !target
      ? workingDirectory
      : directory === undefined
        ? defaultCwd
        : (directory ?? undefined);
  const changeDirectory = (path: string | null) => {
    setDirectory(path);
    setError(undefined);
  };
  const offline = !isDesktop && !isLoading && (!targets.length || (deviceId && !target));
  const disabled = pending || isPreferenceLoading || (!isDesktop && !target);
  const run = async () => {
    if (disabled) return;
    setPending(true);
    setError(undefined);
    try {
      if (target) {
        const fresh = (await mutate().catch(() => undefined))?.find(
          (d) => d.deviceId === target.deviceId,
        );
        if (!fresh?.ownedByCaller || !canHostTerminal(fresh)) {
          setDeviceId(undefined);
          setError(t('terminalPanel.script.offline'));
          return;
        }
        if (
          directory === undefined &&
          defaultCwd === (target.defaultCwd || undefined) &&
          (fresh.defaultCwd || undefined) !== (target.defaultCwd || undefined)
        ) {
          setDeviceId(undefined);
          setError(t('terminalPanel.script.choose'));
          return;
        }
      }
      const { activeTopicId, activeAgentId } = useChatStore.getState();
      const key = activeTopicId || (activeAgentId ? 'agent:' + activeAgentId : 'global');
      const terminal = useChatTerminalStore.getState();
      const session = await terminal.createTab(
        key,
        cwd,
        target?.deviceId,
        ...terminalRoute(engine, target),
      );
      if (!session) {
        setError(t('terminalPanel.createFailed'));
        return;
      }
      const input = scriptInput(session.shell, language, script);
      if (!input || (cwd && session.cwd !== cwd)) {
        terminal.closeTab(key, session.id);
        setError(t('terminalPanel.script.unsupported'));
        return;
      }
      terminal.setTerminalDevice(key, target?.deviceId);
      useGlobalStore.getState().toggleTerminalPanel(true);
      await session.writeInput(input);
      onClose();
    } catch {
      setError(t('terminalPanel.script.failed'));
    } finally {
      setPending(false);
    }
  };

  const selectDevice = (id?: string) => {
    setDirectory(undefined);
    setDeviceId(id);
    setError(undefined);
  };
  return {
    changeDirectory,
    currentDeviceId,
    cwd,
    disabled,
    error,
    offline,
    pending,
    run,
    selectDevice,
    target,
    targets,
  };
};
