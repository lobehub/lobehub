import { Flexbox, Grid, Skeleton } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';

import { MemoryTimelineSkeleton } from '@/components/Skeleton/MemoryList';
import { densityTokens } from '@/styles/density.stylex';

import { type ViewMode } from './ViewModeSwitcher';

const styles = stylex.create({
  card: {
    display: 'flex',
    flexDirection: 'column',
    gap: densityTokens['--lobe-density-content-gap'],
    padding: densityTokens['--lobe-density-card-padding'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
});

const Loading = memo<{ rows?: number; viewMode?: ViewMode }>(({ viewMode, rows = 3 }) => {
  if (viewMode === 'timeline') return <MemoryTimelineSkeleton />;

  return (
    <Grid gap={12} maxItemWidth={240} paddingBlock={8} rows={rows}>
      {Array.from({ length: 6 }).map((_, i) => (
        <Flexbox className={stylex.props(styles.card).className} key={i}>
          <Skeleton.Text fontSize={16} lineHeight={1.4} width={'80%'} />
          <Skeleton.Text rows={5} style={{ marginBottom: 0 }} />
          <Flexbox horizontal gap={8}>
            <Skeleton height={20} width={60} />
            <Skeleton height={20} width={50} />
          </Flexbox>
        </Flexbox>
      ))}
    </Grid>
  );
});

export default Loading;
