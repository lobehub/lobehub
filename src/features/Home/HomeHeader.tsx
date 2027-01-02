import { Flexbox, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useUserStore } from '@/store/user';
import { authSelectors, userProfileSelectors } from '@/store/user/slices/auth/selectors';
import { densityTokens } from '@/styles/density.stylex';

import AgentSelect from './AgentSelect';
import { getGreetingKey } from './greeting';

const COMPACT = ':is(html[data-density="compact"] *)';

const styles = stylex.create({
  root: {
    /* Unbroken names must stay inside the start-aligned header's text lane. */
    maxWidth: '100%',

    /* Start the avatar and greeting on the composer's text line, not its border:
       the composer insets its text by the same content gap. */
    paddingInlineStart: densityTokens['--lobe-density-content-gap'],
  },
  greeting: {
    overflow: 'hidden',
    display: '-webkit-box',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: '2',

    margin: 0,

    fontSize: { default: '22px', [COMPACT]: '20px' },
    lineHeight: 1.4,
    letterSpacing: '-0.01em',
  },
  /* The nav header floats over the scroll area, so the page padding alone would
     tuck the switcher right under it; clear the header by one section gap. */
  dashboard: {
    paddingBlockStart: `calc(${densityTokens['--lobe-density-header-height']} + ${densityTokens['--lobe-density-section-gap']} - ${densityTokens['--lobe-density-page-padding-block-start']})`,
  },
});

interface HomeHeaderProps {
  centered?: boolean;
}

const HomeHeader = memo<HomeHeaderProps>(({ centered }) => {
  const { t } = useTranslation('home');
  const displayName = useUserStore(userProfileSelectors.displayUserName);
  const isLogin = useUserStore(authSelectors.isLogin);

  const greetingKey = getGreetingKey(new Date().getHours());
  const greeting = isLogin
    ? t(`dashboard.greeting.${greetingKey}`, { name: displayName })
    : t(`dashboard.greeting.${greetingKey}Guest`);

  return (
    // The switcher names who speaks and the greeting answers right below it, so
    // the pair reads as one block. The minimal layout's lift math (MINIMAL_LIFT)
    // counts on these heights.
    <Flexbox
      className={stylex.props(styles.root, !centered && styles.dashboard).className}
      gap={8}
      justify={'center'}
    >
      <AgentSelect />
      <Text as={'h1'} className={stylex.props(styles.greeting).className} weight={600}>
        {greeting}
      </Text>
    </Flexbox>
  );
});

export default HomeHeader;
