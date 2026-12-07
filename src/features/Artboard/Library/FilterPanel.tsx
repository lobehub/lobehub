'use client';

import type { ArtboardPhase } from '@lobechat/types';
import { Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { LucideIcon } from 'lucide-react';
import {
  CircleCheckIcon,
  CircleDashedIcon,
  FolderIcon,
  FolderOpenIcon,
  GlobeIcon,
  LayersIcon,
  LockIcon,
} from 'lucide-react';
import { memo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import {
  type ArtboardFacets,
  type ArtboardListFilters,
  type ArtboardVisibility,
  NO_PROJECT,
} from './filters';

const styles = stylex.create({
  count: {
    color: cssVar.colorTextTertiary,
    flex: 'none',
    fontSize: 12,
    fontVariantNumeric: 'tabular-nums',
  },
  label: {
    flex: '1',
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  panel: {
    borderInlineEndColor: cssVar.colorBorderSecondary,
    borderInlineEndStyle: 'solid',
    borderInlineEndWidth: 1,
    display: 'flex',
    flex: 'none',
    flexDirection: 'column',
    gap: 16,
    overflowY: 'auto',
    paddingBlock: 12,
    paddingInline: 8,
    width: 220,
  },
  row: {
    alignItems: 'center',
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
    borderRadius: cssVar.borderRadius,
    borderWidth: 0,
    color: cssVar.colorTextSecondary,
    cursor: 'pointer',
    display: 'flex',
    fontSize: 13,
    gap: 8,
    height: 32,
    paddingInline: 8,
    textAlign: 'start',
    width: '100%',
  },
  rowActive: {
    backgroundColor: { 'default': cssVar.colorFillSecondary, ':hover': cssVar.colorFillSecondary },
    color: cssVar.colorText,
    fontWeight: 500,
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  title: {
    color: cssVar.colorTextTertiary,
    fontSize: 12,
    paddingBlock: 4,
    paddingInline: 8,
  },
});

interface RowProps {
  active: boolean;
  count: number;
  icon: LucideIcon;
  label: ReactNode;
  onClick: () => void;
}

const Row = ({ active, count, icon, label, onClick }: RowProps) => (
  <button
    aria-pressed={active}
    type={'button'}
    {...stylex.props(styles.row, active && styles.rowActive)}
    onClick={onClick}
  >
    <Icon icon={icon} size={14} />
    <span {...stylex.props(styles.label)}>{label}</span>
    <span {...stylex.props(styles.count)}>{count}</span>
  </button>
);

interface FilterPanelProps {
  facets: ArtboardFacets;
  filters: ArtboardListFilters;
  onChange: (filters: ArtboardListFilters) => void;
  total: number;
}

const PHASES = [
  { icon: CircleDashedIcon, key: 'discuss', label: 'artboard.header.phaseDraft' },
  { icon: CircleCheckIcon, key: 'finalized', label: 'artboard.header.phaseFinalized' },
] as const satisfies readonly { icon: LucideIcon; key: ArtboardPhase; label: string }[];

const VISIBILITIES: { icon: LucideIcon; key: ArtboardVisibility }[] = [
  { icon: GlobeIcon, key: 'shared' },
  { icon: LockIcon, key: 'private' },
];

/** Left column of the Docs artboard list: narrow by project, phase and visibility. */
const FilterPanel = memo<FilterPanelProps>(({ facets, filters, onChange, total }) => {
  const { t } = useTranslation('file');
  const { t: tProject } = useTranslation('project');
  // Clicking the active row again clears that filter.
  const toggle = <K extends 'phase' | 'project' | 'visibility'>(
    key: K,
    value: ArtboardListFilters[K],
  ) => onChange({ ...filters, [key]: filters[key] === value ? undefined : value });

  return (
    <nav aria-label={t('docs.section.artboards')} {...stylex.props(styles.panel)}>
      <div {...stylex.props(styles.section)}>
        <Row
          active={!filters.project && !filters.phase && !filters.visibility}
          count={total}
          icon={LayersIcon}
          label={t('docs.artboards.filter.all')}
          onClick={() => onChange({ query: filters.query })}
        />
      </div>
      {facets.projects.length > 0 && (
        <div {...stylex.props(styles.section)}>
          <div {...stylex.props(styles.title)}>{t('docs.artboards.filter.project')}</div>
          {facets.projects.map((project) => (
            <Row
              active={filters.project === project.key}
              count={project.count}
              icon={project.key === NO_PROJECT ? FolderOpenIcon : FolderIcon}
              key={project.key}
              label={
                project.key === NO_PROJECT
                  ? t('docs.artboards.filter.noProject')
                  : project.name || project.key
              }
              onClick={() => toggle('project', project.key)}
            />
          ))}
        </div>
      )}
      <div {...stylex.props(styles.section)}>
        <div {...stylex.props(styles.title)}>{t('docs.artboards.filter.status')}</div>
        {PHASES.map((phase) => (
          <Row
            active={filters.phase === phase.key}
            count={facets.phase[phase.key]}
            icon={phase.icon}
            key={phase.key}
            label={tProject(phase.label)}
            onClick={() => toggle('phase', phase.key)}
          />
        ))}
      </div>
      <div {...stylex.props(styles.section)}>
        <div {...stylex.props(styles.title)}>{t('docs.artboards.filter.visibility')}</div>
        {VISIBILITIES.map((visibility) => (
          <Row
            active={filters.visibility === visibility.key}
            count={facets.visibility[visibility.key]}
            icon={visibility.icon}
            key={visibility.key}
            label={t(`docs.artboards.visibility.${visibility.key}`)}
            onClick={() => toggle('visibility', visibility.key)}
          />
        ))}
      </div>
    </nav>
  );
});

FilterPanel.displayName = 'ArtboardFilterPanel';

export default FilterPanel;
