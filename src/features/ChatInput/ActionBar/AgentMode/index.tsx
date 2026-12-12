import { Flexbox, Icon, Popover, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ChevronDownIcon,
  FolderIcon,
  InfinityIcon,
  LockIcon,
  MessageCircleIcon,
  SearchIcon,
  TerminalIcon,
  WrenchIcon,
} from 'lucide-react';
import { memo, useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useBusinessAgentModeSync } from '@/business/client/hooks/useBusinessAgentMode';
import { SkeletonBar } from '@/components/Skeleton';
import { ICON_SIZE } from '@/const/iconSize';
import { useAgentId } from '@/features/ChatInput/hooks/useAgentId';
import { useChatInputResourceAccess } from '@/features/ChatInput/hooks/useChatInputResourceAccess';
import { useEffectiveAgentMode } from '@/features/ChatInput/hooks/useEffectiveAgentMode';
import { useToggleAgentMode } from '@/features/ChatInput/hooks/useToggleAgentMode';
import { usePermission } from '@/hooks/usePermission';
import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
  activeOption: { backgroundColor: cssVar.colorFillSecondary, backgroundImage: 'none' },
  // Keeps the selected row's resting fill while cancelling the hover highlight.
  activeOptionDisabled: {
    backgroundColor: { 'default': cssVar.colorFillSecondary, ':hover': 'transparent' },
    backgroundImage: 'none',
  },
  agentTooltip: { display: 'flex', flexDirection: 'column', gap: '4px', minWidth: '160px' },
  agentTooltipCap: {
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    fontSize: '12px',
    color: cssVar.colorTextSecondary,
  },
  agentTooltipTitle: {
    marginBlockEnd: '2px',
    fontSize: '12px',
    fontWeight: 600,
    color: cssVar.colorText,
  },
  button: {
    cursor: 'pointer',
    display: 'flex',
    gap: '6px',
    alignItems: 'center',
    height: '28px',
    paddingInline: '8px',
    borderRadius: '999px',
    fontSize: '12px',
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorText },
    backgroundColor: { 'default': cssVar.colorFillTertiary, ':hover': cssVar.colorFillSecondary },
    backgroundImage: 'none',
    transition: 'all 0.2s',
  },
  buttonDisabled: {
    cursor: 'not-allowed',
    opacity: 0.5,
    color: { 'default': cssVar.colorTextSecondary, ':hover': cssVar.colorTextSecondary },
    backgroundColor: { 'default': cssVar.colorFillTertiary, ':hover': cssVar.colorFillTertiary },
  },
  option: {
    cursor: 'pointer',
    width: '100%',
    paddingBlock: '10px',
    paddingInline: '8px',
    borderRadius: cssVar.borderRadius,
    transition: 'background-color 0.2s',
    backgroundColor: { 'default': null, ':hover': cssVar.colorFillSecondary },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  optionDisabled: {
    cursor: 'not-allowed',
    opacity: 0.55,
    backgroundColor: { 'default': null, ':hover': 'transparent' },
    backgroundImage: { 'default': null, ':hover': 'none' },
  },
  optionDesc: {
    fontSize: '12px',
    lineHeight: 1.4,
    color: cssVar.colorTextDescription,
  },
  optionIcon: {
    flexShrink: 0,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadius,
    backgroundColor: cssVar.colorBgElevated,
    backgroundImage: 'none',
  },
  optionTitle: {
    fontSize: densityTokens['--lobe-density-font-size'],
    fontWeight: 500,
    lineHeight: 1.4,
    color: cssVar.colorText,
  },
  // The popup pads its option rows by 4px, so its corner must be one step larger
  // than the rows' radius (borderRadius 8 → borderRadiusLG 12 = 8 + 4) to wrap them
  // concentrically instead of looking tighter than them. StyleX is unlayered, so it
  // outranks the base popup style's border-radius without the `&&&` hack.
  popoverPopup: { borderRadius: cssVar.borderRadiusLG },
});

const AGENT_CAPS = [
  { icon: WrenchIcon, key: 'tools' },
  { icon: SearchIcon, key: 'web' },
  { icon: FolderIcon, key: 'files' },
  { icon: TerminalIcon, key: 'env' },
] as const;

const AgentMode = memo(() => {
  const { t } = useTranslation('chat');
  const agentId = useAgentId();
  const toggleAgentMode = useToggleAgentMode();
  useBusinessAgentModeSync(agentId);
  const [open, setOpen] = useState(false);
  const { allowed: canCreateContent, reason } = usePermission('create_content');
  const { canUseResource, isAccessLoading, isGroupContext } = useChatInputResourceAccess();

  const {
    canSelectAgentMode,
    currentMode,
    isAgentModeUnavailable,
    isPreferenceLoading,
    isModeLocked,
  } = useEffectiveAgentMode(agentId);
  const disabled = !canCreateContent || !canUseResource || isModeLocked;
  const disabledReason = !canCreateContent
    ? reason
    : isModeLocked
      ? t('chatMode.locked')
      : t(isGroupContext ? 'input.viewOnlyGroup' : 'input.viewOnlyAgent');
  const CurrentIcon = currentMode === 'agent' ? InfinityIcon : MessageCircleIcon;

  const handleSelect = useCallback(
    async (mode: 'chat' | 'agent') => {
      if (disabled) return;
      if (mode === 'agent' && !canSelectAgentMode) return;

      setOpen(false);
      await toggleAgentMode(mode === 'agent');
    },
    [canSelectAgentMode, disabled, toggleAgentMode],
  );

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (disabled) return;

      setOpen(nextOpen);
    },
    [disabled],
  );

  const agentTooltip = (
    <div {...stylex.props(styles.agentTooltip)}>
      <div {...stylex.props(styles.agentTooltipTitle)}>{t('chatMode.agent')}</div>
      {AGENT_CAPS.map(({ key, icon }) => (
        <div {...stylex.props(styles.agentTooltipCap)} key={key}>
          <Icon icon={icon} />
          {t(`chatMode.agentCap.${key}`)}
        </div>
      ))}
    </div>
  );

  const chatTooltip = t('chatMode.chatDesc');
  const buttonTooltip = isAgentModeUnavailable
    ? t('chatMode.agentUnsupported')
    : currentMode === 'agent'
      ? agentTooltip
      : chatTooltip;
  const agentDesc = canSelectAgentMode ? t('chatMode.agentDesc') : t('chatMode.agentUnsupported');

  const popoverContent = (
    <Flexbox gap={4} style={{ maxWidth: 320, minWidth: 280 }}>
      <Flexbox
        horizontal
        align="center"
        gap={12}
        className={
          stylex.props(
            styles.option,
            currentMode === 'agent' && styles.activeOption,
            !canSelectAgentMode && styles.optionDisabled,
            currentMode === 'agent' && !canSelectAgentMode && styles.activeOptionDisabled,
          ).className
        }
        onClick={() => handleSelect('agent')}
      >
        <Flexbox
          align="center"
          className={stylex.props(styles.optionIcon).className}
          height={32}
          justify="center"
          width={32}
        >
          <Icon icon={InfinityIcon} size={ICON_SIZE.md} />
        </Flexbox>
        <Flexbox flex={1}>
          <div {...stylex.props(styles.optionTitle)}>{t('chatMode.agent')}</div>
          <div {...stylex.props(styles.optionDesc)}>{agentDesc}</div>
        </Flexbox>
      </Flexbox>

      <Flexbox
        horizontal
        align="center"
        gap={12}
        className={
          stylex.props(styles.option, currentMode === 'chat' && styles.activeOption).className
        }
        onClick={() => handleSelect('chat')}
      >
        <Flexbox
          align="center"
          className={stylex.props(styles.optionIcon).className}
          height={32}
          justify="center"
          width={32}
        >
          <Icon icon={MessageCircleIcon} size={ICON_SIZE.md} />
        </Flexbox>
        <Flexbox flex={1}>
          <div {...stylex.props(styles.optionTitle)}>{t('chatMode.chat')}</div>
          <div {...stylex.props(styles.optionDesc)}>{t('chatMode.chatDesc')}</div>
        </Flexbox>
      </Flexbox>
    </Flexbox>
  );

  const button = (
    <div {...stylex.props(styles.button, disabled && styles.buttonDisabled)}>
      <Icon icon={CurrentIcon} />
      <span>{t(`chatMode.${currentMode}`)}</span>
      <Icon icon={isModeLocked ? LockIcon : ChevronDownIcon} />
    </div>
  );

  // Hold the 28px pill's footprint so the action bar does not shift when it resolves.
  if (isAccessLoading || isPreferenceLoading)
    return <SkeletonBar height={28} radius={999} width={84} />;

  if (disabled)
    return (
      <Tooltip title={disabledReason}>
        <div>{button}</div>
      </Tooltip>
    );

  return (
    <Popover
      className={stylex.props(styles.popoverPopup).className}
      content={popoverContent}
      open={!disabled && open}
      placement="bottomLeft"
      trigger="click"
      styles={{
        // Match the inner viewport's corner to the enlarged popup radius so its
        // border corners don't poke through the rounded popup.
        content: {
          border: `1px solid ${cssVar.colorBorderSecondary}`,
          borderRadius: cssVar.borderRadiusLG,
          padding: 4,
        },
      }}
      onOpenChange={handleOpenChange}
    >
      <div>{open ? button : <Tooltip title={buttonTooltip}>{button}</Tooltip>}</div>
    </Popover>
  );
});

AgentMode.displayName = 'AgentMode';

export default AgentMode;
