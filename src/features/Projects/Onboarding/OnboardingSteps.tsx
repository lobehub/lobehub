import { Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { FolderGit2Icon, GlobeIcon, LibraryIcon, type LucideIcon, TargetIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { densityTokens } from '@/styles/density.stylex';

import BasicRow from './BasicRow';
import ConnectTile from './ConnectTile';
import type { OnboardingChecklist, OnboardingConnection } from './steps';
import type { OnboardingBasicActions } from './useProjectOnboarding';

const styles = stylex.create({
  connect: {
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    paddingBlockStart: densityTokens['--lobe-density-content-gap'],
  },
  tiles: {
    display: 'grid',
    gap: 8,
    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
  },
});

const CONNECT_ICONS: Record<OnboardingConnection['key'], LucideIcon> = {
  directory: FolderGit2Icon,
  goal: TargetIcon,
  knowledge: LibraryIcon,
  site: GlobeIcon,
};

interface OnboardingStepsProps {
  basicActions: OnboardingBasicActions;
  checklist: OnboardingChecklist;
  onOpenConnection: (item: OnboardingConnection) => void;
}

/** The checklist itself: the steps that count, then what to connect when it is needed. */
const OnboardingSteps = ({ basicActions, checklist, onOpenConnection }: OnboardingStepsProps) => {
  const { t } = useTranslation('project');

  const connectStatus = (item: OnboardingConnection) => {
    switch (item.key) {
      case 'site': {
        if (item.site === 'seen') return t('onboarding.connect.site.seen');
        if (item.site === 'waiting') return t('onboarding.connect.site.waiting');
        return t('onboarding.connect.site.description');
      }
      case 'directory': {
        return item.done
          ? t('onboarding.connect.directory.count', { count: item.count })
          : t('onboarding.connect.directory.description');
      }
      case 'knowledge': {
        return item.done
          ? t('onboarding.connect.knowledge.count', { count: item.count })
          : t('onboarding.connect.knowledge.description');
      }
      case 'goal': {
        return item.done
          ? t('onboarding.connect.goal.count', { count: item.count })
          : t('onboarding.connect.goal.description');
      }
    }
  };

  return (
    <>
      <Flexbox>
        {checklist.basics.map((step) => (
          <BasicRow
            actions={basicActions[step.key]}
            done={step.done}
            key={step.key}
            title={t(`onboarding.basics.${step.key}.title`)}
          />
        ))}
      </Flexbox>
      <Flexbox gap={10} {...stylex.props(styles.connect)}>
        <Flexbox horizontal align="baseline" gap={8}>
          <Text fontSize={12} weight={600}>
            {t('onboarding.connect.title')}
          </Text>
          <Text fontSize={12} type="secondary">
            {t('onboarding.connect.hint')}
          </Text>
        </Flexbox>
        <div {...stylex.props(styles.tiles)}>
          {checklist.connect.map((item) => (
            <ConnectTile
              done={item.done}
              icon={CONNECT_ICONS[item.key]}
              key={item.key}
              status={connectStatus(item)}
              title={t(`onboarding.connect.${item.key}.title`)}
              waiting={item.site === 'waiting'}
              onClick={() => onOpenConnection(item)}
            />
          ))}
        </div>
      </Flexbox>
    </>
  );
};

export default OnboardingSteps;
