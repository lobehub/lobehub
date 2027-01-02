'use client';

import { cssVar, Flexbox, Icon, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { CircleDashed } from 'lucide-react';
import { memo } from 'react';

import { CriterionList, CriterionRow, shouldGroupChecks } from '@/features/Acceptance';
import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
  groupHeader: {
    paddingBlock: '8px',
    paddingInline: densityTokens['--lobe-density-content-gap'],
  },
});

export interface PendingAcceptanceCheckItem {
  id: string;
  title: string;
}

interface PendingAcceptanceCheckListProps {
  groupLabel: string;
  items: PendingAcceptanceCheckItem[];
  onOpen: (item: PendingAcceptanceCheckItem) => void;
}

/** The pre-run projection of Acceptance checks: same list grammar, pending verdicts. */
export const PendingAcceptanceCheckList = memo<PendingAcceptanceCheckListProps>(
  ({ groupLabel, items, onOpen }) => {
    const grouped = shouldGroupChecks(items.length);

    return (
      <CriterionList>
        {grouped && (
          <Flexbox
            horizontal
            align={'center'}
            className={stylex.props(styles.groupHeader).className}
            gap={8}
          >
            <Text fontSize={12}>{groupLabel}</Text>
            <Text fontSize={11} type={'secondary'}>
              {items.length}
            </Text>
          </Flexbox>
        )}
        {items.map((item, index) => (
          <CriterionRow
            data-task-acceptance-criterion={item.id}
            key={item.id}
            seq={index + 1}
            title={item.title}
            icon={
              <Icon
                color={cssVar.colorTextQuaternary}
                icon={CircleDashed}
                style={{ flex: 'none' }}
              />
            }
            onOpen={() => onOpen(item)}
          />
        ))}
      </CriterionList>
    );
  },
);

PendingAcceptanceCheckList.displayName = 'PendingAcceptanceCheckList';
