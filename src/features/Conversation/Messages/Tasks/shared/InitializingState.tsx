'use client';

import { Flexbox, Spin, Text, textStyles } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { shinyTextStyles } from '@/styles';
import { useDensityTokens } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';
import { sx } from '@/styles/sx';

import { formatElapsedTime } from './utils';

const styles = stylex.create({
  container: { paddingBlock: densityTokens['--lobe-density-content-gap'] },
});

const InitializingState = memo(() => {
  const { t } = useTranslation('chat');
  const { fontSize } = useDensityTokens();
  const [elapsedTime, setElapsedTime] = useState(0);

  // Timer for updating elapsed time every second
  useEffect(() => {
    const startTime = Date.now();

    const timer = setInterval(() => {
      setElapsedTime(Date.now() - startTime);
    }, 1000);

    return () => clearInterval(timer);
  }, []);

  return (
    <Flexbox className={stylex.props(styles.container).className} gap={12}>
      <Flexbox horizontal align="center" gap={8}>
        <Spin size="small" variant="network" />
        <Text
          className={sx(shinyTextStyles.shinyText, textStyles.shiny).className}
          fontSize={fontSize}
          weight={500}
        >
          {t('task.status.initializing')}
        </Text>
        <Text fontSize={fontSize} type="secondary">
          ({formatElapsedTime(elapsedTime)})
        </Text>
      </Flexbox>
    </Flexbox>
  );
});

InitializingState.displayName = 'InitializingState';

export default InitializingState;
