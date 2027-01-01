// oxlint-disable-next-line stylex-migration/no-emotion-styles -- the role label's inner nodes come from another component and take no className
import { createStaticStyles } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { type CSSProperties } from 'react';

import { imageUrl } from '@/const/url';
import { densityTokens } from '@/styles/density.stylex';

export const styles = stylex.create({
  background: {
    padding: '24px',

    backgroundColor: cssVar.colorBgLayout,
    backgroundPosition: 'center',
    backgroundSize: '120% 120%',
  },
  container: {
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  container_withBackground_true: {
    overflow: 'hidden',
    borderWidth: '2px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorder,
    borderRadius: cssVar.borderRadiusLG,
  },
  footer: {
    padding: densityTokens['--lobe-density-card-padding'],
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorder,
  },
  header: {
    marginBlockEnd: '-24px',
    paddingBlock: densityTokens['--lobe-density-card-padding'],
    paddingInline: '24px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorder,

    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  role: {
    marginBlockStart: '12px',
    paddingBlockStart: densityTokens['--lobe-density-content-gap'],
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'dashed',
    borderBlockStartColor: cssVar.colorBorderSecondary,
    opacity: 0.75,
  },
  url: {
    color: cssVar.colorTextDescription,
  },
});

/** The image path comes from a runtime helper StyleX cannot evaluate, so it rides inline. */
export const backgroundImageStyle: CSSProperties = {
  backgroundImage: `url(${imageUrl('screenshot_background.webp')})`,
};

export const fallback = createStaticStyles(({ css }) => ({
  role: css`
    * {
      font-size: 12px !important;
    }
  `,
}));
