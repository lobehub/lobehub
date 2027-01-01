'use client';

import type { UserCredSummary } from '@lobechat/types';
import { Empty, Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { FC, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { groupCredsByType, sortCredsByUpdatedDesc } from './credFilter';

const styles = stylex.create({
  count: {
    color: cssVar.colorTextQuaternary,
    fontVariantNumeric: 'tabular-nums',
  },
  empty: {
    paddingBlock: '48px',
    paddingInline: '0',
  },
  group: {
    paddingBlockEnd: '4px',
  },
  groupDivided: {
    borderTopColor: cssVar.colorBorderSecondary,
    borderTopStyle: 'solid',
    borderTopWidth: '1px',
    marginBlockStart: '4px',
    paddingBlockStart: '8px',
  },
  groupHeader: {
    alignItems: 'center',
    color: cssVar.colorTextTertiary,
    display: 'flex',
    fontSize: '12px',
    fontWeight: 500,
    gap: '6px',
    lineHeight: '18px',
    paddingBlockEnd: '2px',
    paddingBlockStart: '6px',
  },
});

interface CredGroupedListProps {
  creds: UserCredSummary[];
  renderItem: (cred: UserCredSummary) => ReactNode;
  /**
   * Show the group header even when only one type is present — for hosts
   * without `VaultFilterBar` (e.g. the mobile settings credential screen).
   */
  showSingleGroupHeader?: boolean;
}

/**
 * Renders visible vault rows: flat when every visible item shares one type
 * (the filter bar above already names it), or grouped under lightweight type
 * headers when multiple credential types mix under "All".
 */
export const CredGroupedList: FC<CredGroupedListProps> = ({
  creds,
  renderItem,
  showSingleGroupHeader = false,
}) => {
  const { t } = useTranslation(['setting', 'common']);

  if (creds.length === 0) {
    return (
      <Empty
        className={stylex.props(styles.empty).className}
        description={t('visibilityFilter.empty', { ns: 'common' })}
      />
    );
  }

  const sortedCreds = sortCredsByUpdatedDesc(creds);
  const groups = groupCredsByType(sortedCreds);

  if (groups.length <= 1 && !showSingleGroupHeader) {
    return <Flexbox gap={0}>{sortedCreds.map(renderItem)}</Flexbox>;
  }

  return (
    <Flexbox gap={0}>
      {groups.map((group, index) => (
        <div key={group.type} {...stylex.props(styles.group, index > 0 && styles.groupDivided)}>
          <div {...stylex.props(styles.groupHeader)}>
            <span>{t(`creds.types.${group.type}`)}</span>
            <span {...stylex.props(styles.count)}>{group.items.length}</span>
          </div>
          <Flexbox gap={0}>{group.items.map(renderItem)}</Flexbox>
        </div>
      ))}
    </Flexbox>
  );
};
