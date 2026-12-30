import { BRANDING_NAME } from '@lobechat/business-const';
import { Flexbox, Skeleton } from '@lobehub/ui';
import { Clock3Icon, ClockArrowUp } from 'lucide-react';
import { memo } from 'react';
import { Trans, useTranslation } from 'react-i18next';

import { statsActions, statsSelectors, useStatsStore } from '@/store/stats';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import { formatIntergerNumber } from '@/utils/format';

import TimeLabel from '../components/TimeLabel';

const formatEnglishNumber = (number: number) => {
  if (number === 1) return '1st';
  if (number === 2) return '2nd';
  if (number === 3) return '3rd';
  return `${formatIntergerNumber(number)}th`;
};

const Welcome = memo<{ mobile?: boolean }>(({ mobile }) => {
  const { t, i18n } = useTranslation('auth');
  const [nickname, username] = useUserStore((s) => [
    userProfileSelectors.nickName(s),
    userProfileSelectors.username(s),
  ]);

  statsActions.useFetchRegistration();
  const data = useStatsStore(statsSelectors.registration);

  return (
    <Flexbox padding={mobile ? 16 : 0}>
      {/* One sentence: a phone wraps it as text instead of cutting a row of pieces. */}
      <Flexbox
        align={mobile ? undefined : 'center'}
        gap={8}
        horizontal={!mobile}
        style={{
          display: mobile ? 'block' : undefined,
          fontSize: 16,
          fontWeight: 500,
          whiteSpace: mobile ? 'normal' : undefined,
        }}
      >
        <Trans
          i18nKey="stats.welcome"
          ns={'auth'}
          components={{
            span: !data ? (
              <Skeleton height={24} style={{ minWidth: 40 }} width={40} />
            ) : (
              <span style={{ fontWeight: 'bold' }} />
            ),
          }}
          values={{
            appName: BRANDING_NAME,
            days:
              i18n.language === 'en-US'
                ? formatEnglishNumber(Number(data?.duration || 1))
                : formatIntergerNumber(Number(data?.duration || 1)),
            username: nickname || username,
          }}
        />
      </Flexbox>
      <Flexbox horizontal gap={16} wrap={'wrap'}>
        <TimeLabel date={data?.createdAt} icon={Clock3Icon} title={t('stats.createdAt')} />
        <TimeLabel date={data?.updatedAt} icon={ClockArrowUp} title={t('stats.updatedAt')} />
      </Flexbox>
    </Flexbox>
  );
});

export default Welcome;
