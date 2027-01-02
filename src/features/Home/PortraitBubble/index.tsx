import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useHomeDailyBrief } from '@/hooks/useHomeDailyBrief';
import { densityTokens } from '@/styles/density.stylex';

import GreetingLine from '../GreetingLine';
import { parseGreetingLine } from '../welcomeText';

const COMPACT = ':is(html[data-density="compact"] *)';

const styles = stylex.create({
  // Prose, not a row of chips: a flex container would make the brief's entity
  // links their own flex items and break the sentence into side-by-side columns.
  bubble: {
    overflow: 'hidden',
    display: 'block',

    maxWidth: '100%',
    paddingBlock: { default: '6px', [COMPACT]: '4px' },
    paddingInline: densityTokens['--lobe-density-content-gap'],
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: { default: '14px', [COMPACT]: '12px' },

    fontSize: densityTokens['--lobe-density-font-size'],
    lineHeight: 1.5,
    color: cssVar.colorTextSecondary,

    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  /**
   * Match the 24px action row when a brief replaces an announcement. Limit
   * prose to two lines so optional content cannot push the composer far down.
   */
  line: {
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: '2',

    minHeight: '24px',
  },
});

interface PortraitBubbleProps {
  promo?: ReactNode;
}

const PortraitBubble = memo<PortraitBubbleProps>(({ promo }) => {
  const { t } = useTranslation('home');
  const { currentPair } = useHomeDailyBrief();

  const parsed = currentPair?.welcome ? parseGreetingLine(currentPair.welcome) : undefined;

  return (
    <div {...stylex.props(styles.bubble)}>
      {promo ?? (
        <div {...stylex.props(styles.line)}>
          {parsed?.plain ? <GreetingLine parsed={parsed} /> : t('dashboard.greeting.subtitle')}
        </div>
      )}
    </div>
  );
});

export default PortraitBubble;
