'use client';

import type { ResourceCreatorFilter } from '@lobechat/types';
import {
  ActionIcon,
  cssVar as cssVarJs,
  type DropdownItem,
  DropdownMenu,
  Flexbox,
  Icon,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ListFilterIcon, RotateCwIcon } from 'lucide-react';
import { type KeyboardEvent, memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AgentAvatar from '@/components/AgentAvatar';
import UserAvatar from '@/components/UserAvatar';
import { useFileStore } from '@/store/file';
import type { ResourceCreatorsParams } from '@/store/file/slices/creator/projection';
import { resourceCreatorSelectors } from '@/store/file/slices/creator/selectors';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/slices/auth/selectors';

import type { CreatorColumn } from './CreatorCell';
import {
  clearColumnFilter,
  type CreatorOption,
  getCreatorOptions,
  getSelectedOption,
} from './options';

/** From this many options on, the menu opens with a search box. */
const SEARCH_FROM = 8;

const styles = stylex.create({
  filtered: {
    fontWeight: 500,
    color: cssVar.colorText,
  },
  search: {
    'width': '100%',
    'paddingBlock': '8px',
    'paddingInline': '12px',
    'borderStyle': 'none',
    'outline': 'none',
    'fontSize': '14px',
    'color': cssVar.colorText,
    'backgroundColor': 'transparent',
    '::placeholder': { color: cssVar.colorTextQuaternary },
  },
});

interface CreatorColumnHeaderProps {
  column: CreatorColumn;
  filter: ResourceCreatorFilter;
  /** Hide the filter where the listing already fixes who the creator is. */
  filterable?: boolean;
  isWorkspace: boolean;
  /** The listing whose creators the filter offers. */
  listing: ResourceCreatorsParams;
  onFilterChange: (filter: ResourceCreatorFilter) => void;
}

/** A creator column's header: its title and the filter by member or agent. */
const CreatorColumnHeader = memo<CreatorColumnHeaderProps>(
  ({ column, filter, filterable = true, isWorkspace, listing, onFilterChange }) => {
    const { t } = useTranslation('file');
    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState('');

    const { error, revalidate } = useFileStore((s) => s.useFetchResourceCreators)(listing, open);
    const creators = useFileStore(resourceCreatorSelectors.creators(listing));
    const myAvatar = useUserStore(userProfileSelectors.userAvatar);
    const myName = useUserStore(userProfileSelectors.displayUserName);

    const title = t(`creator.column.${column}`);
    const labelOf = (option: CreatorOption) => {
      switch (option.kind) {
        case 'agent': {
          return option.agent.name || t('creator.agent.untitled');
        }
        case 'member': {
          return option.name;
        }
        // On a personal account "no agent" means you made it.
        case 'no-agent': {
          return isWorkspace ? t('creator.filter.noAgent') : t('creator.filter.me');
        }
      }
    };
    const iconOf = (option: CreatorOption) => {
      switch (option.kind) {
        case 'agent': {
          return (
            <AgentAvatar
              agentId={option.agent.id}
              avatar={option.agent.avatar}
              background={option.agent.backgroundColor ?? undefined}
              name={labelOf(option)}
              size={18}
            />
          );
        }
        case 'member': {
          return <UserAvatar avatar={option.avatar} name={option.name} size={18} />;
        }
        case 'no-agent': {
          return isWorkspace ? undefined : <UserAvatar avatar={myAvatar} name={myName} size={18} />;
        }
      }
    };

    const options = getCreatorOptions(creators, column, isWorkspace);
    const selected = getSelectedOption(filter, column, isWorkspace);
    const searchable = options.length >= SEARCH_FROM;
    const query = searchable ? search.trim().toLowerCase() : '';
    const visible = options.filter((option) => labelOf(option).toLowerCase().includes(query));

    const handleOpenChange = (next: boolean) => {
      setOpen(next);
      if (!next) setSearch('');
    };

    const items: DropdownItem[] = [
      ...(query
        ? []
        : [
            {
              checked: selected === undefined,
              closeOnClick: true,
              key: 'all',
              label: t('creator.filter.all'),
              onCheckedChange: () => {
                if (selected !== undefined)
                  onFilterChange(clearColumnFilter(filter, column, isWorkspace));
              },
              type: 'checkbox' as const,
            },
          ]),
      ...visible.map((option) => ({
        checked: selected === option.key,
        closeOnClick: true,
        icon: iconOf(option),
        key: option.key,
        label: labelOf(option),
        // Picking the current value again takes it off.
        onCheckedChange: () =>
          onFilterChange({
            ...clearColumnFilter(filter, column, isWorkspace),
            ...(selected === option.key ? {} : option.filter),
          }),
        type: 'checkbox' as const,
      })),
      ...(query && visible.length === 0
        ? [{ disabled: true, key: 'no-match', label: t('creator.filter.noMatch') }]
        : []),
      ...(creators
        ? []
        : [
            error
              ? {
                  closeOnClick: false,
                  icon: <Icon color={cssVarJs.colorTextSecondary} icon={RotateCwIcon} />,
                  key: 'retry',
                  label: t('creator.filter.retry'),
                  onClick: () => void revalidate(),
                }
              : { disabled: true, key: 'loading', label: t('creator.filter.loading') },
          ]),
    ];

    return (
      <Flexbox horizontal align={'center'} gap={2}>
        <span {...stylex.props(selected !== undefined && styles.filtered)}>{title}</span>
        {filterable && (
          <DropdownMenu
            items={items}
            open={open}
            placement={'bottomLeft'}
            popupProps={{ style: { maxHeight: 360, minWidth: 200 } }}
            header={
              searchable ? (
                <input
                  autoFocus
                  aria-label={t('creator.filter.search')}
                  placeholder={t('creator.filter.search')}
                  value={search}
                  {...stylex.props(styles.search)}
                  onChange={(event) => setSearch(event.target.value)}
                  onKeyDown={(event: KeyboardEvent) => {
                    // Keep typing in the box: the menu would treat letters as typeahead.
                    if (event.key !== 'Escape' && event.key !== 'ArrowDown')
                      event.stopPropagation();
                  }}
                />
              ) : undefined
            }
            onOpenChange={handleOpenChange}
          >
            <ActionIcon
              active={open || selected !== undefined}
              color={selected === undefined ? cssVarJs.colorTextTertiary : cssVarJs.colorPrimary}
              icon={ListFilterIcon}
              size={{ blockSize: 20, size: 12 }}
              title={t('creator.filter.title', { column: title })}
            />
          </DropdownMenu>
        )}
      </Flexbox>
    );
  },
);

CreatorColumnHeader.displayName = 'ResourceCreatorColumnHeader';

export default CreatorColumnHeader;
