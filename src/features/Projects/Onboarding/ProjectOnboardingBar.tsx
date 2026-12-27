import { ActionIcon, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronDownIcon, ChevronRightIcon, ListTodoIcon, XIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useProjectDefaultChannel } from '@/business/client/channel/useProjectDefaultChannel';
import { ICON_SIZE } from '@/const/iconSize';
import { type ProjectDetail, useCurrentProjectDetail, useProjectStore } from '@/store/project';

import OnboardingSteps from './OnboardingSteps';
import { useOnboardingCardAllowed } from './useOnboardingActions';
import { useProjectOnboarding } from './useProjectOnboarding';

const styles = stylex.create({
  bar: {
    borderBlockEndColor: cssVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: 1,
    flexShrink: 0,
  },
  // The conversation below keeps most of the height, however short the window is.
  steps: {
    maxHeight: '50vh',
    overflowY: 'auto',
    paddingBlockEnd: 16,
    paddingInline: 16,
  },
  summary: {
    minHeight: 44,
    paddingBlock: 6,
    paddingInline: 16,
  },
  toggle: {
    alignItems: 'center',
    backgroundColor: 'transparent',
    borderStyle: 'none',
    color: cssVar.colorText,
    cursor: 'pointer',
    display: 'flex',
    flexGrow: 1,
    gap: 8,
    minWidth: 0,
    padding: 0,
    textAlign: 'start',
  },
});

interface OnboardingBarProps {
  detail: ProjectDetail;
  /** The conversation is under way: the bar steps back to one line. */
  hasMessages: boolean;
  onComposerRequest: () => void;
}

const OnboardingBar = ({ detail, hasMessages, onComposerRequest }: OnboardingBarProps) => {
  const { t } = useTranslation('project');
  const stepsId = useId();
  const [picked, setPicked] = useState<boolean>();
  const { basicActions, checklist, dismiss, openConnection, visible } = useProjectOnboarding(
    detail,
    onComposerRequest,
  );

  if (!visible) return null;

  const open = picked ?? !hasMessages;
  const next = checklist.basics.find((step) => !step.done);

  return (
    <section aria-label={t('onboarding.title')} {...stylex.props(styles.bar)}>
      <Flexbox horizontal align="center" gap={8} {...stylex.props(styles.summary)}>
        <button
          aria-controls={stepsId}
          aria-expanded={open}
          type="button"
          onClick={() => setPicked(!open)}
          {...stylex.props(styles.toggle)}
        >
          <Icon color={cssVar.colorTextDescription} icon={ListTodoIcon} size={ICON_SIZE.sm} />
          <Text style={{ flexShrink: 0 }} weight={500}>
            {t('onboarding.title')}
          </Text>
          <Text fontSize={12} style={{ flexShrink: 0 }} type="secondary">
            {t('onboarding.progress', { completed: checklist.completed, total: checklist.total })}
          </Text>
          {!open && next && (
            <Text ellipsis fontSize={13} type="secondary">
              {t(`onboarding.basics.${next.key}.title`)}
            </Text>
          )}
          <Icon
            color={cssVar.colorTextDescription}
            icon={open ? ChevronDownIcon : ChevronRightIcon}
            size={ICON_SIZE.sm}
          />
        </button>
        {!open && next && basicActions[next.key]}
        <ActionIcon icon={XIcon} size="small" title={t('onboarding.dismiss')} onClick={dismiss} />
      </Flexbox>
      {open && (
        <Flexbox gap={12} id={stepsId} {...stylex.props(styles.steps)}>
          <OnboardingSteps
            basicActions={basicActions}
            checklist={checklist}
            onOpenConnection={openConnection}
          />
        </Flexbox>
      )}
    </section>
  );
};

interface ProjectOnboardingBarProps {
  channelId: string;
  /** Puts the cursor in the channel's composer for a first conversation. */
  onComposerRequest: () => void;
  projectId: string;
}

/** A project's setup checklist on top of the channel the project opens in; other channels have none. */
const ProjectOnboardingBar = ({
  channelId,
  projectId,
  onComposerRequest,
}: ProjectOnboardingBarProps) => {
  const allowed = useOnboardingCardAllowed(projectId);
  useProjectStore((s) => s.useFetchProjectDetail)(allowed ? projectId : undefined);
  const detail = useCurrentProjectDetail(projectId);
  const defaultChannel = useProjectDefaultChannel(
    projectId,
    detail?.project.coordinatorAgentId ?? '',
  );

  if (!allowed || !detail || defaultChannel.channelId !== channelId) return null;

  return (
    <OnboardingBar
      detail={detail}
      hasMessages={defaultChannel.hasMessages}
      onComposerRequest={onComposerRequest}
    />
  );
};

export default ProjectOnboardingBar;
