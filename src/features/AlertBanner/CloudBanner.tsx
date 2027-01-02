'use client';

import { LOBE_CHAT_CLOUD, UTM_SOURCE } from '@lobechat/business-const';
import { Button, Center, Flexbox, Icon, lobeStaticStylish } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useSize } from 'ahooks';
import { ArrowRightIcon } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import Marquee from 'react-fast-marquee';
import { useTranslation } from 'react-i18next';

import { OFFICIAL_URL } from '@/const/url';
import { useIsDark } from '@/hooks/useIsDark';
import { sx } from '@/styles/sx';
import { isOnServerSide } from '@/utils/env';

export const BANNER_HEIGHT = 40;

const styles = stylex.create({
  // Painted by lobe-ui's `gradientAnimation`, merged onto the same element.
  background: {
    position: 'absolute',

    width: 'max(64%, 1280px)',
    height: '100%',

    opacity: 0.8,
    filter: 'blur(60px)',
  },
  containerDark: {
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: cssVar.colorFill,
  },
  containerLight: {
    position: 'relative',
    overflow: 'hidden',
    backgroundColor: cssVar.colorFillSecondary,
  },
  wrapper: {
    zIndex: 1,
    overflow: 'hidden',
    maxWidth: '100%',
  },
});

const CloudBanner = memo<{ mobile?: boolean }>(({ mobile }) => {
  const ref = useRef(null);
  const contentRef = useRef(null);
  const size = useSize(ref);
  const contentSize = useSize(contentRef);
  const isDarkMode = useIsDark();
  const { t } = useTranslation('common');
  const [isTruncated, setIsTruncated] = useState(mobile);

  useEffect(() => {
    if (mobile || isOnServerSide || !size || !contentSize) return;
    setIsTruncated(contentSize.width > size.width - 120);
  }, [size, contentSize, mobile]);

  const content = (
    <Flexbox horizontal align={'center'} flex={'none'} gap={8} ref={contentRef}>
      <b>{t('alert.cloud.title', { name: LOBE_CHAT_CLOUD })}:</b>
      <span>
        {t(mobile ? 'alert.cloud.descOnMobile' : 'alert.cloud.desc', {
          credit: new Intl.NumberFormat('en-US', { minimumFractionDigits: 2 }).format(0.5),
          name: LOBE_CHAT_CLOUD,
        })}
      </span>
    </Flexbox>
  );
  return (
    <Center
      className={stylex.props(isDarkMode ? styles.containerDark : styles.containerLight).className}
      flex={'none'}
      height={BANNER_HEIGHT}
      paddingInline={16}
      ref={ref}
      width={'100%'}
    >
      <div {...sx(styles.background, lobeStaticStylish.gradientAnimation)} />
      <Center horizontal className={stylex.props(styles.wrapper).className} gap={16} width={'100%'}>
        {isTruncated ? <Marquee pauseOnHover>{content}</Marquee> : content}
        <a
          href={`${OFFICIAL_URL}?utm_source=${UTM_SOURCE}&utm_medium=banner`}
          rel="noreferrer"
          target="_blank"
        >
          <Button size={'small'} variant="primary">
            {t('alert.cloud.action')} <Icon icon={ArrowRightIcon} />
          </Button>
        </a>
      </Center>
    </Center>
  );
});

export default CloudBanner;
