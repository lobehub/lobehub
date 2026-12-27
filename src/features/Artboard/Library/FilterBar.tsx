'use client';

import type { ArtboardPhase } from '@lobechat/types';
import { Flexbox, SearchBar, Segmented, Select } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import {
  type ArtboardFacets,
  type ArtboardListFilters,
  type ArtboardVisibility,
  NO_PROJECT,
} from './filters';

const ALL = '__all__';

interface FilterBarProps {
  facets: ArtboardFacets;
  filters: ArtboardListFilters;
  onChange: (filters: ArtboardListFilters) => void;
  total: number;
}

const withCount = (label: string, count: number) => `${label} · ${count}`;

/** Top of the Docs artboard list: status tabs, project and visibility pickers, search. */
const FilterBar = memo<FilterBarProps>(({ facets, filters, onChange, total }) => {
  const { t } = useTranslation('file');
  const { t: tProject } = useTranslation('project');

  return (
    <Flexbox horizontal align={'center'} gap={8} wrap={'wrap'}>
      <Segmented
        value={filters.phase ?? ALL}
        options={[
          { label: withCount(t('docs.artboards.filter.allPhases'), total), value: ALL },
          {
            label: withCount(tProject('artboard.header.phaseDraft'), facets.phase.discuss),
            value: 'discuss',
          },
          {
            label: withCount(tProject('artboard.header.phaseFinalized'), facets.phase.finalized),
            value: 'finalized',
          },
        ]}
        onChange={(value) =>
          onChange({ ...filters, phase: value === ALL ? undefined : (value as ArtboardPhase) })
        }
      />
      <Select
        popupMatchSelectWidth={false}
        style={{ flex: 'none', width: 160 }}
        value={filters.project ?? ALL}
        options={[
          { label: t('docs.artboards.filter.allProjects'), value: ALL },
          ...facets.projects.map((project) => ({
            label: withCount(
              project.key === NO_PROJECT
                ? t('docs.artboards.filter.noProject')
                : project.name || project.key,
              project.count,
            ),
            value: project.key,
          })),
        ]}
        onChange={(value: string) =>
          onChange({ ...filters, project: value === ALL ? undefined : value })
        }
      />
      <Select
        popupMatchSelectWidth={false}
        style={{ flex: 'none', width: 140 }}
        value={filters.visibility ?? ALL}
        options={[
          { label: t('docs.artboards.filter.allVisibility'), value: ALL },
          ...(['shared', 'private'] as const).map((key) => ({
            label: withCount(t(`docs.artboards.visibility.${key}`), facets.visibility[key]),
            value: key,
          })),
        ]}
        onChange={(value: string) =>
          onChange({
            ...filters,
            visibility: value === ALL ? undefined : (value as ArtboardVisibility),
          })
        }
      />
      <Flexbox flex={1} style={{ minWidth: 200 }}>
        <SearchBar
          allowClear
          placeholder={t('docs.artboards.search')}
          value={filters.query}
          variant={'filled'}
          onChange={(event) => onChange({ ...filters, query: event.target.value })}
        />
      </Flexbox>
    </Flexbox>
  );
});

FilterBar.displayName = 'ArtboardFilterBar';

export default FilterBar;
