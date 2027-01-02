import { Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { type PropsWithChildren } from 'react';
import { memo } from 'react';

import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
  desc: {
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: 1,
    height: '28px',
    marginBlockStart: '4px !important',
    marginBlockEnd: '0 !important',
    fontSize: densityTokens['--lobe-density-font-size'],
    lineHeight: '28px',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    transition: `margin-block-start 0.3s ${cssVar.motionEaseInOut}, height 0.3s ${cssVar.motionEaseInOut}, opacity 0.2s ${cssVar.motionEaseInOut}`,
  },
  // No margin here: the `!important` start margin on `desc` always outranked the hidden
  // state's `margin-block-start: 0`, so hiding only ever collapsed height and opacity.
  hideDesc: {
    height: 0,
    opacity: 0,
  },
});

const CollapseDesc = memo<PropsWithChildren<{ hide?: boolean }>>(({ children, hide }) => {
  return (
    <Text as={'p'} className={stylex.props(styles.desc, hide && styles.hideDesc).className}>
      {children}
    </Text>
  );
});

export default CollapseDesc;
