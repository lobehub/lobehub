'use client';

import { validateVideoFileSize } from '@lobechat/utils/client';
import { Icon, Modal, toast, Upload } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  CheckIcon,
  FileUp,
  LibraryBig,
  PlusIcon,
  Settings2Icon,
  TargetIcon,
  TypeIcon,
} from 'lucide-react';
import { memo, Suspense, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useInRouterContext, useLocation } from 'react-router';

import { openAttachKnowledgeModal } from '@/features/LibraryModal';
import { useMediaUploadAbility } from '@/hooks/useMediaUploadAbility';
import { useModelSupportToolUse } from '@/hooks/useModelSupportToolUse';
import { useAgentStore } from '@/store/agent';
import { agentSelectors } from '@/store/agent/selectors';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';
import { featureFlagsSelectors, useServerConfigStore } from '@/store/serverConfig';
import { useDensityTokens } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';
import { isMobileSurface } from '@/utils/mobileSurface';

import { useAgentId } from '../../hooks/useAgentId';
import { useChatInputResourceAccess } from '../../hooks/useChatInputResourceAccess';
import { useChatInputUpload } from '../../hooks/useChatInputUpload';
import { useEffectiveModel } from '../../hooks/useEffectiveModel';
import { useLargeFileLocalPath } from '../../hooks/useLargeFileLocalPath';
import { insertGoalTag } from '../../InputEditor/ActionTag/goalTag';
import { useChatInputStore } from '../../store';
import { type ActionDropdownMenuItems } from '../components/ActionDropdown';
import { ChatInputAction } from '../components/ChatInputAction';
import SubmenuChevron from '../components/SubmenuChevron';
import { useControls as useKnowledgeControls } from '../Knowledge/useControls';
import ParamsControls from '../Params/Controls';
import { usePopupToolsMenuItem } from './usePopupToolsMenuItem';
import { useSkillsMenuItem } from './useSkillsMenuItem';
import { useToolsMenuItem } from './useToolsMenuItem';
import { useVaultMenuItem } from './useVaultMenuItem';

const styles = stylex.create({
  activeLabel: {
    display: 'flex',
    gap: densityTokens['--lobe-density-section-gap'],
    alignItems: 'center',
    justifyContent: 'space-between',
    width: '100%',
    color: 'inherit',
  },
  activeLabelText: {
    overflow: 'hidden',
    minWidth: '0',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  countChip: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: '18px',
    height: '18px',
    paddingBlock: '0',
    paddingInline: '6px',
    borderRadius: '9px',
    fontSize: '11px',
    lineHeight: '18px',
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillSecondary,
    backgroundImage: 'none',
  },
  hotArea: {
    '::before': {
      content: '""',
      position: 'absolute',
      inset: 0,
      backgroundColor: 'transparent',
    },
  },
  labelWithChip: { display: 'inline-flex', gap: '8px', alignItems: 'center' },
});

const renderActive = (label: string, active: boolean) =>
  active ? (
    <div {...stylex.props(styles.activeLabel)}>
      <span {...stylex.props(styles.activeLabelText)}>{label}</span>
      <Icon icon={CheckIcon} />
    </div>
  ) : (
    label
  );

const renderLabelWithCount = (label: string, count: number) =>
  count > 0 ? (
    <span {...stylex.props(styles.labelWithChip)}>
      <span>{label}</span>
      <span {...stylex.props(styles.countChip)}>{count}</span>
    </span>
  ) : (
    label
  );

/** Joins non-empty groups with a single divider between each pair. */
const joinMenuGroups = (groups: ActionDropdownMenuItems[]): ActionDropdownMenuItems =>
  groups
    .filter((group) => group.length > 0)
    .flatMap((group, index) => (index === 0 ? group : [{ type: 'divider' as const }, ...group]));

/**
 * Rows that act on the message being written and nothing else: attach a file,
 * mark the message as a goal, toggle the formatting toolbar. They work in any
 * composer, including one that has no conversation yet.
 */
const useMessageMenuItems = (close: () => void) => {
  const { t } = useTranslation('chat');
  const { t: tEditor } = useTranslation('editor');
  const agentId = useAgentId();

  const upload = useChatInputUpload();
  const { model, provider } = useEffectiveModel(agentId);
  const [showTypoBar, setShowTypoBar] = useChatInputStore((s) => [s.showTypoBar, s.setShowTypoBar]);
  const editor = useChatInputStore((s) => s.editor);
  const routeLargeFilesToLocalPaths = useLargeFileLocalPath(agentId, editor);
  const { canUploadImage, canUploadVideo, canUploadAudio } = useMediaUploadAbility(
    model,
    provider,
    agentId,
  );

  return useMemo(() => {
    const uploadItems: ActionDropdownMenuItems = [
      {
        closeOnClick: false,
        icon: <Icon icon={FileUp} />,
        key: 'upload-file-or-image',
        label: (
          <Upload
            multiple
            beforeUpload={(file) => {
              if (file.type.startsWith('image') && !canUploadImage) return false;
              if (file.type.startsWith('video') && !canUploadVideo) return false;
              if (file.type.startsWith('audio') && !canUploadAudio) return false;
              const validation = validateVideoFileSize(file);
              if (!validation.isValid) {
                toast.error(
                  t('upload.validation.videoSizeExceeded', {
                    actualSize: validation.actualSize,
                    maxSize: validation.maxSize,
                  }),
                );
                return false;
              }
              return true;
            }}
            onFiles={async (files) => {
              close();
              editor?.focus();
              const filesToUpload = routeLargeFilesToLocalPaths(files);
              if (filesToUpload.length > 0) await upload(filesToUpload, agentId);
            }}
          >
            <div {...stylex.props(styles.hotArea)}>{t('upload.action.fileOrImageUpload')}</div>
          </Upload>
        ),
      },
    ];

    // Goal creation has one canonical entry: drop the goal chip at the head of
    // the composer. The agent then plans and calls builtin-goal.createGoal,
    // regardless of whether this conversation already has a topic.
    const goalItems: ActionDropdownMenuItems = [
      {
        icon: TargetIcon,
        key: 'set-topic-goal',
        // Same string as the chip it inserts: one label for the affordance,
        // so the menu row and the chip can never drift apart.
        label: tEditor('slash.goal'),
        onClick: () => {
          insertGoalTag(editor, tEditor('slash.goal'));
        },
      },
    ];

    // Formatting toolbar toggle — trailing switch; toggle by clicking the switch or the whole row
    const typoItem: ActionDropdownMenuItems[number] = {
      checked: Boolean(showTypoBar),
      icon: TypeIcon,
      key: 'typo',
      label: tEditor('actions.typobar.title'),
      onCheckedChange: (checked: boolean) => setShowTypoBar(checked),
      type: 'switch',
    };

    return { goalItems, typoItem, uploadItems };
  }, [
    agentId,
    canUploadAudio,
    canUploadImage,
    canUploadVideo,
    close,
    editor,
    routeLargeFilesToLocalPaths,
    setShowTypoBar,
    showTypoBar,
    t,
    tEditor,
    upload,
  ]);
};

/**
 * The full menu of a conversation's composer: the message rows plus the ones
 * that belong to the open conversation — its agent's knowledge, and the tools,
 * skills and advanced params of its working sidebar.
 */
const useConversationPlusMenuItems = ({
  close,
  onOpenParams,
  toolsMenuItem,
}: {
  close: () => void;
  /**
   * Set where no working sidebar is mounted: advanced params open through it, and
   * the skills row, which only leads to that sidebar, is left out.
   */
  onOpenParams?: () => void;
  toolsMenuItem: ActionDropdownMenuItems[number];
}): ActionDropdownMenuItems => {
  const { t } = useTranslation('chat');
  const { t: tSetting } = useTranslation('setting');
  const agentId = useAgentId();
  const { canConfigureResource } = useChatInputResourceAccess();
  const { goalItems, typoItem, uploadItems } = useMessageMenuItems(close);

  const { enableKnowledgeBase } = useServerConfigStore(featureFlagsSelectors);

  const { model, provider } = useEffectiveModel(agentId);
  const isAgentModeEnabled = useAgentStore(agentSelectors.isAgentModeEnabled);
  const [showRightPanel, workingSidebarTab, openWorkingSidebar, toggleRightPanel] = useGlobalStore(
    (s) => [
      systemStatusSelectors.showRightPanel(s),
      s.status.workingSidebarTab,
      s.openWorkingSidebar,
      s.toggleRightPanel,
    ],
  );
  const isParamsPanelActive = Boolean(showRightPanel) && workingSidebarTab === 'params';

  const enableFC = useModelSupportToolUse(model, provider);
  const handleOpenKnowledge = useCallback(() => {
    close();
    openAttachKnowledgeModal();
  }, [close]);
  const {
    enabledCount: knowledgeEnabledCount,
    footer: knowledgeFooter,
    items: knowledgeItems,
  } = useKnowledgeControls({ openAttachKnowledgeModal: handleOpenKnowledge });
  const closeDropdown = useCallback(() => close(), [close]);
  const skillsMenuItem = useSkillsMenuItem(closeDropdown);
  const disabledCredentialKeys = useAgentStore(
    (s) => s.agentMap[agentId]?.chatConfig?.disabledCredentialKeys,
  );
  const vaultMenuItem = useVaultMenuItem(closeDropdown, disabledCredentialKeys);

  const handleToggleParams = useCallback(() => {
    close();
    if (onOpenParams) {
      onOpenParams();
      return;
    }
    if (isParamsPanelActive) {
      toggleRightPanel(false);
      return;
    }
    openWorkingSidebar('params');
  }, [close, isParamsPanelActive, onOpenParams, openWorkingSidebar, toggleRightPanel]);

  return useMemo<ActionDropdownMenuItems>(() => {
    const toolsItems: ActionDropdownMenuItems =
      isAgentModeEnabled && enableFC ? [toolsMenuItem] : [];

    // Memory and web search are activation entries of the Tools popover now: they
    // live in its "Auto" group, can be disabled there, and carry their own settings,
    // so this menu only owns the route to them.
    // Selecting a skill adds composer context; unlike tool configuration, it
    // does not require resource-edit permission or model function calling.
    // The vault attaches a saved credential to this message by reference, which the run
    // uses through the credentials tool; like skills, it needs no resource-edit permission.
    const coreItems: ActionDropdownMenuItems = [
      ...(canConfigureResource ? toolsItems : []),
      ...(onOpenParams ? [] : [skillsMenuItem]),
      vaultMenuItem,
    ];

    // Formatting toolbar is always available; advanced params only when the
    // user can configure resources.
    const formatItems: ActionDropdownMenuItems = [
      typoItem,
      // Advanced parameter settings — only when resources can be configured.
      ...(canConfigureResource
        ? [
            {
              icon: Settings2Icon,
              key: 'params',
              label: renderActive(
                tSetting('settingModel.params.title'),
                isParamsPanelActive && !onOpenParams,
              ),
              onClick: handleToggleParams,
            } as ActionDropdownMenuItems[number],
          ]
        : []),
    ];

    // "Add Attachments..." merges file upload with the knowledge base (libraries / files).
    // When the knowledge base is disabled there is no submenu, so Upload stays a top-level entry.
    const attachmentsItems: ActionDropdownMenuItems = enableKnowledgeBase
      ? [
          {
            children: [
              ...uploadItems,
              ...(canConfigureResource && knowledgeItems.length > 0
                ? [{ type: 'divider' as const }, ...knowledgeItems]
                : canConfigureResource
                  ? [
                      {
                        disabled: true,
                        key: 'knowledge-empty',
                        label: t('knowledgeBase.related.empty'),
                      },
                    ]
                  : []),
            ],
            // Trailing chevron (replaces base-ui's default triangle submenu arrow,
            // which is hidden via the .lobe-submenu-chevron rule in ActionDropdown).
            extra: <SubmenuChevron />,
            footer: canConfigureResource ? knowledgeFooter : undefined,
            icon: LibraryBig,
            key: 'attachments',
            label: renderLabelWithCount(
              t('plus.addAttachments'),
              canConfigureResource ? knowledgeEnabledCount : 0,
            ),
          } as ActionDropdownMenuItems[number],
        ]
      : uploadItems;

    // [attachments] | [tools · skills · vault] | [set goal] | [formatting · params]
    return joinMenuGroups([attachmentsItems, coreItems, goalItems, formatItems]);
  }, [
    canConfigureResource,
    enableFC,
    enableKnowledgeBase,
    goalItems,
    handleToggleParams,
    isAgentModeEnabled,
    isParamsPanelActive,
    knowledgeEnabledCount,
    knowledgeFooter,
    knowledgeItems,
    onOpenParams,
    skillsMenuItem,
    t,
    toolsMenuItem,
    tSetting,
    typoItem,
    uploadItems,
    vaultMenuItem,
  ]);
};

/**
 * The menu of a composer that starts a new conversation from outside one
 * (Home). There is no working sidebar to hand off to and no open agent whose
 * knowledge the picker would edit, so only the message rows remain:
 * [upload] | [set goal] | [formatting].
 */
export const useLauncherPlusMenuItems = ({
  close,
}: {
  close: () => void;
}): ActionDropdownMenuItems => {
  const { goalItems, typoItem, uploadItems } = useMessageMenuItems(close);

  return useMemo(
    () => joinMenuGroups([uploadItems, goalItems, [typoItem]]),
    [goalItems, typoItem, uploadItems],
  );
};

/**
 * The menu of a group chat's composer. A group is many agents, so rows that configure
 * one agent (tools, knowledge, advanced params) have no clear subject here. Only the
 * message rows remain: [upload] | [vault] | [set goal] | [formatting].
 */
export const useGroupPlusMenuItems = ({
  close,
}: {
  close: () => void;
}): ActionDropdownMenuItems => {
  const { goalItems, typoItem, uploadItems } = useMessageMenuItems(close);
  // The message goes to the supervisor, so its disabled credentials stay out of the list.
  const agentId = useAgentId();
  const disabledCredentialKeys = useAgentStore(
    (s) => s.agentMap[agentId]?.chatConfig?.disabledCredentialKeys,
  );
  const vaultMenuItem = useVaultMenuItem(close, disabledCredentialKeys);

  return useMemo(
    () => joinMenuGroups([uploadItems, [vaultMenuItem], goalItems, [typoItem]]),
    [goalItems, typoItem, uploadItems, vaultMenuItem],
  );
};

export const useMainPlusMenuItems = ({ close }: { close: () => void }): ActionDropdownMenuItems => {
  const closeDropdown = useCallback(() => close(), [close]);
  const toolsMenuItem = useToolsMenuItem(closeDropdown);

  return useConversationPlusMenuItems({ close, toolsMenuItem });
};

const usePopupPlusMenuItems = ({ close }: { close: () => void }): ActionDropdownMenuItems => {
  const closeDropdown = useCallback(() => close(), [close]);
  const toolsMenuItem = usePopupToolsMenuItem(closeDropdown);

  return useConversationPlusMenuItems({ close, toolsMenuItem });
};

/** A phone mounts no working sidebar: tools open as a submenu and params in a dialog. */
export const useMobilePlusMenuItems = ({
  close,
  onOpenParams,
}: {
  close: () => void;
  onOpenParams: () => void;
}): ActionDropdownMenuItems => {
  const closeDropdown = useCallback(() => close(), [close]);
  const toolsMenuItem = usePopupToolsMenuItem(closeDropdown);

  return useConversationPlusMenuItems({ close, onOpenParams, toolsMenuItem });
};

type PlusMenuItemsHook = (options: { close: () => void }) => ActionDropdownMenuItems;

/**
 * The trigger stays hook-free: every store subscription and the whole item tree
 * live in the `use…PlusMenuItems` hook, which ActionDropdown only invokes from
 * inside the popup — so opening a conversation no longer pays for a menu nobody
 * opened.
 */
const PlusActionBase = memo<{
  tooltip?: 'plus.contextTooltip' | 'plus.title';
  useItems: PlusMenuItemsHook;
}>(({ tooltip = 'plus.contextTooltip', useItems }) => {
  const { t } = useTranslation('chat');
  const { controlHeight, iconSize } = useDensityTokens();

  return (
    <ChatInputAction
      icon={PlusIcon}
      size={{ blockSize: controlHeight, borderRadius: controlHeight / 2, size: iconSize }}
      title={t(tooltip)}
      tooltipProps={{ placement: 'top' }}
      dropdown={{
        menu: { useItems },
        minWidth: 196,
        placement: 'topLeft',
      }}
    />
  );
});

PlusActionBase.displayName = 'PlusActionBase';

const MobilePlusAction = memo(() => {
  const { t } = useTranslation('setting');
  const [paramsOpen, setParamsOpen] = useState(false);
  const openParams = useCallback(() => setParamsOpen(true), []);
  const useItems: PlusMenuItemsHook = ({ close }) =>
    useMobilePlusMenuItems({ close, onOpenParams: openParams });

  return (
    <>
      <PlusActionBase useItems={useItems} />
      {/* Kept in the composer's tree, whose store tells the form which agent it edits. */}
      <Modal
        destroyOnHidden
        footer={null}
        open={paramsOpen}
        styles={{ body: { padding: 0 } }}
        title={t('settingModel.params.title')}
        onCancel={() => setParamsOpen(false)}
      >
        <div style={{ height: '60dvh' }}>
          <ParamsControls variant={'sidebar'} />
        </div>
      </Modal>
    </>
  );
});

MobilePlusAction.displayName = 'MobilePlusAction';

const PlusActionInRouter = memo(() => {
  const { pathname } = useLocation();

  return (
    <PlusActionBase
      useItems={pathname.startsWith('/popup') ? usePopupPlusMenuItems : useMainPlusMenuItems}
    />
  );
});

PlusActionInRouter.displayName = 'PlusActionInRouter';

const PlusAction = memo(() => {
  const inRouter = useInRouterContext();

  if (isMobileSurface()) return <MobilePlusAction />;

  return inRouter ? <PlusActionInRouter /> : <PlusActionBase useItems={useMainPlusMenuItems} />;
});

PlusAction.displayName = 'PlusAction';

const PlusFallback = () => {
  const { controlHeight, iconSize } = useDensityTokens();

  return (
    <ChatInputAction
      disabled
      icon={PlusIcon}
      size={{ blockSize: controlHeight, borderRadius: controlHeight / 2, size: iconSize }}
      title=""
    />
  );
};

const Plus = () => (
  <Suspense fallback={<PlusFallback />}>
    <PlusAction />
  </Suspense>
);

/**
 * The `+` of a composer that starts a new conversation (Home): upload, goal and
 * formatting only. See `useLauncherPlusMenuItems`.
 */
export const LauncherPlus = () => (
  <Suspense fallback={<PlusFallback />}>
    <PlusActionBase useItems={useLauncherPlusMenuItems} />
  </Suspense>
);

/** The `+` of a group chat: message rows only, no agent configuration. See `useGroupPlusMenuItems`. */
export const GroupPlus = () => (
  <Suspense fallback={<PlusFallback />}>
    <PlusActionBase tooltip={'plus.title'} useItems={useGroupPlusMenuItems} />
  </Suspense>
);

export default Plus;
