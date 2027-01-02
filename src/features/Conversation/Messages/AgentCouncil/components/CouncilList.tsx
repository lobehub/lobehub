'use client';

import { type UIChatMessage } from '@lobechat/types';
import { Divider, Flexbox } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import isEqual from 'fast-deep-equal';
import { Fragment, memo } from 'react';

import WideScreenContainer from '@/features/WideScreenContainer';
import { useGlobalStore } from '@/store/global';
import { systemStatusSelectors } from '@/store/global/selectors';

import { SCROLL_COLUMN_ATTRIBUTE } from './columnScroll';
import CouncilMember from './CouncilMember';
import ScrollShadowWithButton from './ScrollShadowWithButton';

/**
 * Half of the visible width, so that two members fit side by side: 66px are the
 * padding and the divider. Below 320px a column takes the width of a phone and
 * lets the next one peek in.
 */
const styles = stylex.create({
  column: {
    position: 'relative',
    flexShrink: 0,
    width: 'clamp(min(320px, 100cqw - 72px), (100cqw - 66px) / 2, 480px)',
  },
});

export type DisplayMode = 'horizontal' | 'tab';

interface CouncilListProps {
  activeTab: number;
  displayMode?: DisplayMode;
  members?: UIChatMessage[];
}

const CouncilList = memo<CouncilListProps>(({ members, displayMode, activeTab }) => {
  const wideScreen = useGlobalStore(systemStatusSelectors.wideScreen);
  if (!members || members.length === 0) {
    return null;
  }

  switch (displayMode) {
    case 'tab': {
      const activeMember = members[activeTab];
      if (!activeMember) return null;

      return (
        <WideScreenContainer>
          <CouncilMember index={activeTab} item={activeMember} />
        </WideScreenContainer>
      );
    }

    default: {
      if (members.length < 2) {
        return (
          <WideScreenContainer gap={16}>
            {members.map((member, idx) => {
              if (!member) return null;
              return <CouncilMember index={idx} item={member} key={member.id} />;
            })}
          </WideScreenContainer>
        );
      }
      return (
        <ScrollShadowWithButton>
          <Flexbox horizontal justify={wideScreen ? 'flex-start' : 'center'} paddingInline={16}>
            {members?.map((member, idx) => {
              if (!member) return null;
              return (
                <Fragment key={member.id}>
                  <Flexbox
                    className={stylex.props(styles.column).className}
                    gap={12}
                    {...{ [SCROLL_COLUMN_ATTRIBUTE]: '' }}
                  >
                    <CouncilMember index={idx} item={member} />
                  </Flexbox>
                  {idx < members?.length - 1 && (
                    <Divider
                      dashed
                      orientation={'vertical'}
                      style={{ alignSelf: 'stretch', height: 'unset', marginInline: 16 }}
                    />
                  )}
                </Fragment>
              );
            })}
          </Flexbox>
        </ScrollShadowWithButton>
      );
    }
  }
}, isEqual);

export default CouncilList;
