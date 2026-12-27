import { ActionIcon, Block, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { XIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import type { ProjectDetail } from '@/store/project';
import { sx } from '@/styles/sx';

import OnboardingSteps from './OnboardingSteps';
import { useOnboardingCardAllowed } from './useOnboardingActions';
import { useProjectOnboarding } from './useProjectOnboarding';

const styles = stylex.create({
  bar: {
    backgroundColor: cssVar.colorFillSecondary,
    borderRadius: 2,
    height: 4,
    overflow: 'hidden',
  },
  fill: {
    backgroundColor: cssVar.colorPrimary,
    height: '100%',
    transitionDuration: '300ms',
    transitionProperty: 'width',
  },
});

interface ProjectOnboardingCardProps {
  detail: ProjectDetail;
  /** Brings the home composer into view for a first conversation. */
  onComposerRequest: () => void;
}

const OnboardingChecklistCard = ({ detail, onComposerRequest }: ProjectOnboardingCardProps) => {
  const { t } = useTranslation('project');
  const { basicActions, checklist, dismiss, openConnection, visible } = useProjectOnboarding(
    detail,
    onComposerRequest,
  );

  if (!visible) return null;

  return (
    <Block gap={12} padding={16} style={{ borderRadius: 12 }} variant="outlined">
      <Flexbox horizontal align="center" justify="space-between">
        <Flexbox horizontal align="baseline" gap={8}>
          <Text weight={600}>{t('onboarding.title')}</Text>
          <Text fontSize={12} type="secondary">
            {t('onboarding.progress', { completed: checklist.completed, total: checklist.total })}
          </Text>
        </Flexbox>
        <ActionIcon icon={XIcon} size="small" title={t('onboarding.dismiss')} onClick={dismiss} />
      </Flexbox>
      <div {...stylex.props(styles.bar)}>
        <div
          {...sx(styles.fill, {
            width: `${(checklist.completed / checklist.total) * 100}%`,
          })}
        />
      </div>
      <OnboardingSteps
        basicActions={basicActions}
        checklist={checklist}
        onOpenConnection={openConnection}
      />
    </Block>
  );
};

const ProjectOnboardingCard = (props: ProjectOnboardingCardProps) => {
  const allowed = useOnboardingCardAllowed(props.detail.project.id);
  if (!allowed) return null;

  return <OnboardingChecklistCard {...props} />;
};

export default ProjectOnboardingCard;
