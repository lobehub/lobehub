'use client';

import { ActionIcon, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useSize } from 'ahooks';
import { ChevronLeftIcon } from 'lucide-react';
import { type ReactNode, useRef } from 'react';

import NavHeader from '@/features/NavHeader';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';
import { densityTokens } from '@/styles/density.stylex';

import { NarrowPageContext } from './SidePanel';

/** Below this a panel would leave too little of the list to read. */
const TWO_COLUMNS = 760;

const styles = stylex.create({
  body: {
    flex: '1',
    minHeight: 0,
    overflowY: 'auto',
  },
  content: {
    paddingBlock: 16,
    paddingInline: densityTokens['--lobe-density-space2xl'],
  },
  header: {
    borderBlockEndColor: cssVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: 1,
  },
});

interface PageFrameProps {
  /** The page it belongs to, when the sidebar does not list it. */
  back?: { label: string; to: string };
  children: ReactNode;
  count?: number;
  /** Stays below the scrolled content. */
  footer?: ReactNode;
  icon?: ReactNode;
  /** The panel beside the page. */
  panel?: ReactNode;
  /** The id of the scroll container, for a list that only renders what is in view. */
  scrollId?: string;
  title: string;
}

/** A page of the Skills area: its name on top, what it lists below, and a panel at the end. */
const PageFrame = ({
  back,
  children,
  count,
  footer,
  icon,
  panel,
  scrollId,
  title,
}: PageFrameProps) => {
  const ref = useRef<HTMLDivElement>(null);
  const width = useSize(ref)?.width;
  return (
    <Flexbox
      horizontal
      height={'100%'}
      ref={ref}
      style={{ minHeight: 0, position: 'relative' }}
      width={'100%'}
    >
      <Flexbox flex={1} height={'100%'} style={{ minWidth: 0 }}>
        <div {...stylex.props(styles.header)}>
          <NavHeader
            left={
              <Flexbox
                horizontal
                align={'center'}
                gap={8}
                paddingInline={8}
                style={{ minWidth: 0 }}
              >
                {back && (
                  <WorkspaceLink aria-label={back.label} to={back.to}>
                    <ActionIcon icon={ChevronLeftIcon} size={'small'} title={back.label} />
                  </WorkspaceLink>
                )}
                {icon}
                <Text ellipsis as={'h1'} fontSize={14} style={{ margin: 0 }} weight={600}>
                  {title}
                </Text>
                {count !== undefined && <Text type={'secondary'}>{count}</Text>}
              </Flexbox>
            }
          />
        </div>
        <div id={scrollId} {...stylex.props(styles.body)}>
          <div {...stylex.props(styles.content)}>{children}</div>
        </div>
        {footer}
      </Flexbox>
      <NarrowPageContext value={!!width && width < TWO_COLUMNS}>{panel}</NarrowPageContext>
    </Flexbox>
  );
};

PageFrame.displayName = 'SkillPageFrame';

export default PageFrame;
