'use client';

import {
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  AccordionTrigger,
  Flexbox,
  Text,
} from '@lobehub/ui';
import {
  Activity,
  Award,
  BarChart3,
  Gauge,
  LoaderPinwheel,
  Server,
  Target,
  TrendingUp,
  Trophy,
  Volleyball,
  Zap,
} from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import NavItem from '@/features/NavPanel/components/NavItem';
import SectionTitle, { useSectionTriggerStyle } from '@/features/NavPanel/components/SectionTitle';
import SkeletonList from '@/features/NavPanel/components/SkeletonList';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { benchmarkSelectors, useEvalStore } from '@/store/eval';
import { isModifierClick } from '@/utils/navigation';

const SYSTEM_ICONS = [
  LoaderPinwheel,
  Volleyball,
  Server,
  Target,
  Award,
  Trophy,
  Activity,
  BarChart3,
  TrendingUp,
  Gauge,
  Zap,
];

const getSystemIcon = (id: string) => {
  const hash = id.split('').reduce((acc, char) => acc + char.charCodeAt(0), 0);
  return SYSTEM_ICONS[hash % SYSTEM_ICONS.length];
};

interface BenchmarkListProps {
  activeKey: string;
  itemKey: string;
}

const BenchmarkList = memo<BenchmarkListProps>(({ activeKey, itemKey }) => {
  const sectionTriggerStyle = useSectionTriggerStyle();
  const { t } = useTranslation('eval');
  const navigate = useWorkspaceAwareNavigate();
  const benchmarkList = useEvalStore(benchmarkSelectors.agentBenchmarkList);
  const isInit = useEvalStore((s) => s.benchmarkListInit);

  return (
    <AccordionItem value={itemKey}>
      <AccordionHeader>
        <AccordionTrigger style={sectionTriggerStyle}>
          <Flexbox horizontal align="center" gap={4}>
            <SectionTitle>{t('sidebar.benchmarks')}</SectionTitle>
            {benchmarkList.length > 0 && (
              <Text fontSize={12} type="secondary">
                {benchmarkList.length}
              </Text>
            )}
          </Flexbox>
        </AccordionTrigger>
      </AccordionHeader>
      <AccordionPanel>
        <Flexbox gap={1} paddingBlock={1}>
          {!isInit ? (
            <SkeletonList rows={3} />
          ) : benchmarkList.length > 0 ? (
            benchmarkList.map((b: any) => (
              <WorkspaceLink
                key={b.id}
                to={`/eval/bench/${b.id}`}
                onClick={(e) => {
                  if (isModifierClick(e)) return;
                  e.preventDefault();
                  navigate(`/eval/bench/${b.id}`);
                }}
              >
                <NavItem
                  active={activeKey === `bench-${b.id}`}
                  icon={getSystemIcon(b.id)}
                  iconSize={ICON_SIZE.sm}
                  title={b.name}
                />
              </WorkspaceLink>
            ))
          ) : (
            <Text fontSize={12} style={{ padding: '8px 12px' }} type="secondary">
              {t('benchmark.empty')}
            </Text>
          )}
        </Flexbox>
      </AccordionPanel>
    </AccordionItem>
  );
});

export default BenchmarkList;
