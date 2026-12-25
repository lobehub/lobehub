'use client';

import { Block, Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import ListSkeleton from '@/components/ListSkeleton';
import { AGENT_SHARE_SETTINGS_WIDTH } from '@/const/layoutTokens';
import WideScreenContainer from '@/features/WideScreenContainer';
import type { RouteSkeletonProps } from '@/spa/router/routeMeta';

import AgentProfileNavSkeleton from './AgentProfileNav';
import SkeletonBar from './Bar';

const styles = stylex.create({
  strip: {
    columnGap: 24,
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(104px, 1fr))',
    paddingBlock: 16,
    paddingInline: 20,
    rowGap: 16,
  },
  tabs: {
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorder,
  },
});

/**
 * Body of the share settings page: the link card, the tab strip, then the default (visitors) tab,
 * a strip of numbers over the visitor list. Reused by the page's own data-loading state so the
 * layout does not jump between route load and share fetch.
 */
export const AgentShareSettingsBodySkeleton = () => (
  <Flexbox aria-busy gap={16} paddingBlock={16}>
    <Block gap={16} padding={20} variant={'outlined'}>
      <Flexbox horizontal align={'center'} gap={16} justify={'space-between'}>
        <Flexbox gap={6}>
          <SkeletonBar height={16} width={112} />
          <SkeletonBar height={12} width={260} />
        </Flexbox>
        <SkeletonBar height={22} radius={11} width={44} />
      </Flexbox>
      <SkeletonBar height={32} width={'100%'} />
    </Block>
    {/* Mirrors `ShareTabs`: three underline tabs on a hairline. */}
    <Flexbox horizontal className={stylex.props(styles.tabs).className} gap={24} paddingBlock={10}>
      <SkeletonBar height={14} width={64} />
      <SkeletonBar height={14} width={64} />
      <SkeletonBar height={14} width={64} />
    </Flexbox>
    <Flexbox gap={24}>
      <Block variant={'outlined'}>
        <div {...stylex.props(styles.strip)}>
          {[36, 36, 48, 64].map((width, index) => (
            <Flexbox gap={8} key={index}>
              <SkeletonBar height={12} width={48} />
              <SkeletonBar height={20} width={width} />
            </Flexbox>
          ))}
        </div>
      </Block>
      <Flexbox gap={12}>
        <SkeletonBar height={14} width={72} />
        <Block variant={'outlined'}>
          <ListSkeleton rows={3} />
        </Block>
      </Flexbox>
    </Flexbox>
  </Flexbox>
);

/** Route-level skeleton for `/agent/:aid/share` (see `agentShareRouteMeta`). */
const AgentShareSkeleton = ({ chrome = 'page' }: RouteSkeletonProps) => (
  <Flexbox aria-busy flex={1} height={'100%'} style={{ minHeight: 0, overflow: 'hidden' }}>
    {chrome !== 'body' && <AgentProfileNavSkeleton />}
    <Flexbox flex={1} style={{ minHeight: 0, overflow: 'hidden' }}>
      <WideScreenContainer minWidth={AGENT_SHARE_SETTINGS_WIDTH}>
        <AgentShareSettingsBodySkeleton />
      </WideScreenContainer>
    </Flexbox>
  </Flexbox>
);

export default AgentShareSkeleton;
