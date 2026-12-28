'use client';

import { Flexbox } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

import SkeletonBar from './Bar';

const styles = stylex.create({
  files: {
    borderInlineEndColor: cssVar.colorBorderSecondary,
    borderInlineEndStyle: 'solid',
    borderInlineEndWidth: 1,
    flex: 'none',
    padding: 8,
    width: 180,
  },
  header: {
    borderBlockEndColor: cssVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: 1,
    flex: 'none',
    paddingBlock: 12,
    paddingInline: 16,
  },
});

/** The skill's file rail beside its document, as `SkillViewer` lays them out. */
export const SkillContentSkeleton = () => (
  <Flexbox aria-busy horizontal flex={1} style={{ minHeight: 0, overflow: 'hidden' }}>
    <Flexbox gap={12} {...stylex.props(styles.files)}>
      <Flexbox paddingBlock={6} paddingInline={8}>
        <SkeletonBar height={12} width={32} />
      </Flexbox>
      <SkeletonBar height={28} />
    </Flexbox>
    <Flexbox flex={1} gap={20} padding={16} style={{ minWidth: 0 }}>
      <SkeletonBar height={44} radius={cssVar.borderRadiusLG} />
      <SkeletonBar height={28} width={'36%'} />
      <Flexbox gap={12}>
        <SkeletonBar height={14} width={'92%'} />
        <SkeletonBar height={14} width={'84%'} />
        <SkeletonBar height={14} width={'58%'} />
      </Flexbox>
    </Flexbox>
  </Flexbox>
);

/** The tab row over the document, as `SkillTabs` lays them out in a side panel. */
export const SkillTabsSkeleton = () => (
  <Flexbox aria-busy>
    <Flexbox horizontal gap={8} paddingBlock={8} paddingInline={16}>
      <SkeletonBar height={24} width={72} />
      <SkeletonBar height={24} width={60} />
      <SkeletonBar height={24} width={48} />
    </Flexbox>
    <Flexbox gap={20} padding={16}>
      <SkeletonBar height={44} radius={cssVar.borderRadiusLG} />
      <SkeletonBar height={28} width={'36%'} />
      <Flexbox gap={12}>
        <SkeletonBar height={14} width={'92%'} />
        <SkeletonBar height={14} width={'84%'} />
        <SkeletonBar height={14} width={'58%'} />
      </Flexbox>
    </Flexbox>
  </Flexbox>
);

/** One skill's page: the title row over its content. */
const SkillPageSkeleton = () => (
  <Flexbox height={'100%'} style={{ minHeight: 0 }} width={'100%'}>
    <Flexbox {...stylex.props(styles.header)}>
      <SkeletonBar height={24} width={160} />
    </Flexbox>
    <SkillContentSkeleton />
  </Flexbox>
);

export default SkillPageSkeleton;
