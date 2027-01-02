'use client';

import { isDesktop } from '@lobechat/const';
import {
  ActionIcon,
  Button,
  type ContextMenuItem,
  ContextMenuTrigger,
  Flexbox,
  Icon,
  Select,
  TabsIndicator,
  TabsList,
  TabsRoot,
  TabsTab,
  Text,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  CloudOffIcon,
  CopyXIcon,
  LoaderCircleIcon,
  MonitorOffIcon,
  PlusIcon,
  SquareSplitHorizontalIcon,
  SquareTerminalIcon,
  XIcon,
} from 'lucide-react';
import { memo, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useInRouterContext } from 'react-router';

import { useCurrentMachine } from '@/features/DeviceManager/devicePicker';
import {
  CloudWakeUpgradeAction,
  ManagedDeviceWakeEmptyState,
} from '@/features/WorkingDirectory/sources/ManagedDeviceWakeEmptyState';
import { useChatStore } from '@/store/chat';
import { useGlobalStore } from '@/store/global';
import { densityTokens } from '@/styles/density.stylex';

import SplitView from './SplitView';
import type { TerminalTab } from './store';
import { useChatTerminalStore } from './store';
import { buildTargetOptions, LOCAL_TARGET } from './targetOptions';
import { useTerminalTarget } from './useTerminalTarget';

const EMPTY_TABS: TerminalTab[] = [];

const styles = stylex.create({
  container: {
    overflow: 'hidden',
    height: '100%',
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  indicator: {
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
    boxShadow: 'none',
  },
  tab: {
    gap: '4px',
    height: '24px',
    paddingInlineStart: '8px',
    paddingInlineEnd: '4px',
    fontWeight: 'normal',
    color: { 'default': null, ':is([data-active])': cssVar.colorText },
  },
  tabBar: {
    flex: 'none',
    paddingBlock: '4px',
    paddingInline: '8px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
  tabList: {
    gap: '4px',
    padding: 0,
    borderRadius: 0,
    backgroundColor: 'transparent',
    backgroundImage: 'none',
  },
  tabs: {
    width: 'auto',
  },
  view: {
    overflow: 'hidden',
    flex: '1',
    minHeight: 0,
    paddingBlockStart: '4px',
    paddingBlockEnd: '8px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
  },
  wakeBanner: {
    display: 'flex',
    flex: 'none',
    gap: '8px',
    alignItems: 'center',
    justifyContent: 'space-between',

    paddingBlock: '6px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,

    fontSize: '12px',
    color: cssVar.colorTextSecondary,

    backgroundColor: cssVar.colorFillQuaternary,
  },
  wakeBannerLabel: {
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    minWidth: 0,
  },
  wakeBannerText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
});

const Content = memo(() => {
  const { t } = useTranslation(['chat', 'device']);
  const inRouter = useInRouterContext();

  const topicId = useChatStore((s) => s.activeTopicId);
  const agentId = useChatStore((s) => s.activeAgentId);
  const toggleTerminalPanel = useGlobalStore((s) => s.toggleTerminalPanel);

  // Tabs are bound to the topic: sessions created here only show for this topic.
  const topicKey = topicId || (agentId ? `agent:${agentId}` : 'global');

  const tabs = useChatTerminalStore((s) => s.tabsByTopic[topicKey]) ?? EMPTY_TABS;
  const activeTabId = useChatTerminalStore((s) => s.activeTabIds[topicKey]);
  const creating = useChatTerminalStore((s) => !!s.creatingByTopic[topicKey]);
  const createError = useChatTerminalStore((s) => s.createErrors[topicKey]);
  const createTab = useChatTerminalStore((s) => s.createTab);
  const closeTab = useChatTerminalStore((s) => s.closeTab);
  const closeOtherTabs = useChatTerminalStore((s) => s.closeOtherTabs);
  const setActiveTab = useChatTerminalStore((s) => s.setActiveTab);
  const splitPane = useChatTerminalStore((s) => s.splitPane);
  const closePane = useChatTerminalStore((s) => s.closePane);
  const setActivePane = useChatTerminalStore((s) => s.setActivePane);
  const setPaneFlex = useChatTerminalStore((s) => s.setPaneFlex);

  const currentMachine = useCurrentMachine();
  const {
    canSpawn,
    cwd,
    retryWake,
    selectTarget,
    targetDevice,
    targetDeviceId,
    targetDeviceName,
    targetScope,
    targets,
    wakeState,
  } = useTerminalTarget(topicKey, agentId || undefined);

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs.at(-1);

  const prevTabCountRef = useRef(0);

  const openTab = () =>
    targetScope
      ? createTab(topicKey, cwd, targetDeviceId, targetScope)
      : createTab(topicKey, cwd, targetDeviceId);

  const openSplitPane = () => {
    if (!activeTab) return;
    return targetScope
      ? splitPane(topicKey, activeTab.id, cwd, targetDeviceId, targetScope)
      : splitPane(topicKey, activeTab.id, cwd, targetDeviceId);
  };

  // Open a first shell automatically when this topic has none yet and we know
  // where it would run. Runs on open / topic switch / target arrival only — NOT
  // on tab-count changes, so closing the last tab doesn't respawn a shell.
  useEffect(() => {
    prevTabCountRef.current = tabs.length;
    if (tabs.length === 0 && canSpawn) void openTab();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topicKey, canSpawn]);

  // Closing the last tab (X button or the shell exiting) collapses the panel.
  useEffect(() => {
    if (tabs.length === 0 && prevTabCountRef.current > 0) toggleTerminalPanel(false);
    prevTabCountRef.current = tabs.length;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs.length]);

  const tabMenuItems = (tabId: string): ContextMenuItem[] => [
    {
      icon: XIcon,
      key: 'close',
      label: t('terminalPanel.closeTab'),
      onClick: () => closeTab(topicKey, tabId),
    },
    {
      disabled: tabs.length <= 1,
      icon: CopyXIcon,
      key: 'closeOthers',
      label: t('terminalPanel.closeOtherTabs'),
      onClick: () => closeOtherTabs(topicKey, tabId),
    },
  ];

  // This computer goes by its own name, tagged, as in every other device picker.
  const localLabel = currentMachine.hostname
    ? `${currentMachine.hostname} · ${t('picker.thisDevice', { ns: 'device' })}`
    : t('terminalPanel.targetLocal');
  // Keep an explicitly selected device visible in the trigger even if it drops
  // out of `targets` (for example after entering `failed` during wake polling).
  const displayTargets =
    targetDevice && !targets.some((item) => item.deviceId === targetDevice.deviceId)
      ? [targetDevice, ...targets]
      : targets;
  const targetOptions = buildTargetOptions(displayTargets, isDesktop ? localLabel : undefined);

  const renderWakeBanner = () => {
    if (!wakeState) return null;
    if (wakeState === 'cloud-waking') {
      return (
        <div {...stylex.props(styles.wakeBanner)}>
          <div {...stylex.props(styles.wakeBannerLabel)}>
            <Icon spin icon={LoaderCircleIcon} />
            <span {...stylex.props(styles.wakeBannerText)}>
              {targetDeviceName
                ? t('workingPanel.localFile.cloudWaking.titleNamed', { name: targetDeviceName })
                : t('workingPanel.localFile.cloudWaking.title')}
            </span>
          </div>
        </div>
      );
    }
    if (wakeState === 'cloud-wake-refused-funds' || wakeState === 'cloud-wake-refused-quota') {
      return (
        <div {...stylex.props(styles.wakeBanner)}>
          <div {...stylex.props(styles.wakeBannerLabel)}>
            <Icon icon={CloudOffIcon} />
            <span {...stylex.props(styles.wakeBannerText)}>
              {t(
                wakeState === 'cloud-wake-refused-funds'
                  ? 'heteroAgent.executionTarget.wakeNoDeviceTime'
                  : 'heteroAgent.executionTarget.wakeRunningLimit',
              )}
            </span>
          </div>
          {inRouter && <CloudWakeUpgradeAction size={'small'} variant={'outline'} />}
        </div>
      );
    }
    if (wakeState === 'device-offline') {
      return (
        <div {...stylex.props(styles.wakeBanner)}>
          <div {...stylex.props(styles.wakeBannerLabel)}>
            <Icon icon={MonitorOffIcon} />
            <span {...stylex.props(styles.wakeBannerText)}>
              {t('workingPanel.files.deviceOfflineNotice')}
            </span>
          </div>
        </div>
      );
    }
    return (
      <div {...stylex.props(styles.wakeBanner)}>
        <div {...stylex.props(styles.wakeBannerLabel)}>
          <Icon icon={CloudOffIcon} />
          <span {...stylex.props(styles.wakeBannerText)}>
            {t(
              wakeState === 'cloud-wake-slow'
                ? 'workingPanel.localFile.cloudWakeSlow.title'
                : 'workingPanel.localFile.cloudWakeFailed.title',
            )}
          </span>
        </div>
        {retryWake && (
          <Button size={'small'} variant={'outline'} onClick={retryWake}>
            {t('workingPanel.localFile.cloudWakeRetry')}
          </Button>
        )}
      </div>
    );
  };

  return (
    <Flexbox className={stylex.props(styles.container).className}>
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.tabBar).className}
        gap={4}
      >
        <TabsRoot
          className={stylex.props(styles.tabs).className}
          size={'small'}
          value={activeTab?.id ?? null}
          onValueChange={(next) => {
            if (typeof next === 'string') setActiveTab(topicKey, next);
          }}
        >
          <TabsList className={stylex.props(styles.tabList).className}>
            <TabsIndicator className={stylex.props(styles.indicator).className} />
            {tabs.map((tab) => (
              <ContextMenuTrigger items={() => tabMenuItems(tab.id)} key={tab.id}>
                <TabsTab className={stylex.props(styles.tab).className} value={tab.id}>
                  <SquareTerminalIcon size="1em" />
                  {tab.title}
                  <ActionIcon
                    icon={XIcon}
                    size={{ blockSize: 20, size: 12 }}
                    title={t('terminalPanel.closeTab')}
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(topicKey, tab.id);
                    }}
                  />
                </TabsTab>
              </ContextMenuTrigger>
            ))}
          </TabsList>
        </TabsRoot>
        <ActionIcon
          disabled={!canSpawn || creating}
          icon={PlusIcon}
          loading={creating || wakeState === 'cloud-waking'}
          size={'small'}
          title={t('terminalPanel.newTab')}
          onClick={() => openTab()}
        />
        <Flexbox flex={1} />
        <Select
          options={targetOptions}
          size={'small'}
          // The trigger defaults to `width: 100%`, which fills the whole tab bar.
          style={{ flex: 'none', maxWidth: 240, minWidth: 120, width: 'auto' }}
          value={targetDeviceId ?? LOCAL_TARGET}
          onChange={(value) => selectTarget(String(value))}
        />
        <ActionIcon
          disabled={!activeTab || creating || !canSpawn}
          icon={SquareSplitHorizontalIcon}
          size={'small'}
          title={t('terminalPanel.split')}
          onClick={() => openSplitPane()}
        />
        <ActionIcon
          icon={XIcon}
          size={'small'}
          title={t('terminalPanel.close')}
          onClick={() => toggleTerminalPanel(false)}
        />
      </Flexbox>
      {activeTab && renderWakeBanner()}
      <div {...stylex.props(styles.view)}>
        {activeTab ? (
          <SplitView
            activePaneId={activeTab.activePaneId}
            panes={activeTab.panes}
            onActivatePane={(paneId) => setActivePane(topicKey, activeTab.id, paneId)}
            onClosePane={(paneId) => closePane(topicKey, paneId)}
            onResize={(flex) => setPaneFlex(topicKey, activeTab.id, flex)}
          />
        ) : wakeState ? (
          <Flexbox align={'center'} flex={1} height={'100%'} justify={'center'}>
            <ManagedDeviceWakeEmptyState
              deviceName={targetDeviceName}
              kind={wakeState}
              surface={'terminal'}
              onRetry={retryWake}
            />
          </Flexbox>
        ) : createError ? (
          <Flexbox align={'center'} flex={1} gap={8} height={'100%'} justify={'center'}>
            <Text type={'secondary'}>{t('terminalPanel.createFailed')}</Text>
            <Button onClick={() => openTab()}>{t('retry', { ns: 'common' })}</Button>
          </Flexbox>
        ) : null}
      </div>
    </Flexbox>
  );
});

export default Content;
