'use client';

import {
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  AccordionTrigger,
  Button,
  Flexbox,
  Text,
} from '@lobehub/ui';
import { Beaker, RotateCw } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import NavItem from '@/features/NavPanel/components/NavItem';
import SectionTitle, { useSectionTriggerStyle } from '@/features/NavPanel/components/SectionTitle';
import SkeletonList from '@/features/NavPanel/components/SkeletonList';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { experimentSelectors, useEvalStore } from '@/store/eval';
import { isModifierClick } from '@/utils/navigation';

interface ExperimentListProps {
  activeKey: string;
  itemKey: string;
}

const ExperimentList = memo<ExperimentListProps>(({ activeKey, itemKey }) => {
  const sectionTriggerStyle = useSectionTriggerStyle();
  const { t } = useTranslation('eval');
  const { t: tCommon } = useTranslation('common');
  const navigate = useWorkspaceAwareNavigate();
  const experimentList = useEvalStore(experimentSelectors.agentExperimentList);
  const isInit = useEvalStore((s) => s.experimentListInit);
  const useFetchExperiments = useEvalStore((s) => s.useFetchExperiments);
  const { error, mutate } = useFetchExperiments();

  // Error gates before the skeleton: a failed fetch never settles `isInit`, so
  // without this branch the list would hang on SkeletonList forever (ux Feedback).
  const body = (() => {
    if (error && !isInit) {
      return (
        <Flexbox gap={4} padding={'8px 12px'}>
          <Text fontSize={12} type={'secondary'}>
            {t('experiment.list.error')}
          </Text>
          <Button icon={RotateCw} size={'small'} variant={'ghost'} onClick={() => mutate()}>
            {tCommon('retry')}
          </Button>
        </Flexbox>
      );
    }

    if (!isInit) return <SkeletonList rows={3} />;

    if (experimentList.length === 0) {
      return (
        <Text fontSize={12} style={{ padding: '8px 12px' }} type="secondary">
          {t('experiment.empty')}
        </Text>
      );
    }

    return experimentList.map((experiment) => (
      <WorkspaceLink
        key={experiment.id}
        to={`/eval/experiments/${experiment.id}`}
        onClick={(e) => {
          if (isModifierClick(e)) return;
          e.preventDefault();
          navigate(`/eval/experiments/${experiment.id}`);
        }}
      >
        <NavItem
          active={activeKey === `experiment-${experiment.id}`}
          icon={Beaker}
          iconSize={ICON_SIZE.sm}
          title={experiment.name}
        />
      </WorkspaceLink>
    ));
  })();

  return (
    <AccordionItem value={itemKey}>
      <AccordionHeader>
        <AccordionTrigger style={sectionTriggerStyle}>
          <Flexbox horizontal align="center" gap={4}>
            <SectionTitle>{t('sidebar.experiments')}</SectionTitle>
            {experimentList.length > 0 && (
              <Text fontSize={12} type="secondary">
                {experimentList.length}
              </Text>
            )}
          </Flexbox>
        </AccordionTrigger>
      </AccordionHeader>
      <AccordionPanel>
        <Flexbox gap={1} paddingBlock={1}>
          {body}
        </Flexbox>
      </AccordionPanel>
    </AccordionItem>
  );
});

export default ExperimentList;
