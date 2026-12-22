'use client';

import { ICON_SIZE } from '@lobechat/const/iconSize';
import { Button, confirmModal, Divider, Flexbox, Icon, Tag, Text, toast } from '@lobehub/ui';
import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import { MonitorIcon, SmartphoneIcon, TabletIcon } from 'lucide-react';
import { Fragment, memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import SkeletonBar from '@/components/Skeleton/Bar';
import { useClientDataSWR } from '@/libs/swr';
import { userService } from '@/services/user';
import { useUserStore } from '@/store/user';

import ProfileRow from './ProfileRow';

dayjs.extend(relativeTime);

const SESSIONS_KEY = 'user-auth-sessions';

type SessionItem = Awaited<ReturnType<typeof userService.listSessions>>[number];

const DEVICE_ICON = {
  desktop: MonitorIcon,
  mobile: SmartphoneIcon,
  tablet: TabletIcon,
} as const;

const SessionRow = memo<{ onRevoked: () => void; session: SessionItem }>(
  ({ session, onRevoked }) => {
    const { t } = useTranslation(['auth', 'common']);
    const logout = useUserStore((s) => s.logout);
    const [loading, setLoading] = useState(false);

    const name =
      [session.browser, session.os].filter(Boolean).join(' · ') ||
      t('profile.sessions.unknownDevice');
    const detail = [
      session.ipAddress,
      t('profile.sessions.lastActive', { time: dayjs(session.lastActiveAt).fromNow() }),
    ]
      .filter(Boolean)
      .join(' · ');

    const revoke = async () => {
      setLoading(true);
      try {
        const { isCurrent } = await userService.revokeSession(session.id);
        if (isCurrent) {
          await logout();
          return;
        }
        onRevoked();
      } catch (error) {
        console.error('Failed to sign out the session:', error);
        toast.error(t('profile.sessions.revokeError'));
      }
      setLoading(false);
    };

    return (
      <Flexbox horizontal align={'center'} gap={12} paddingBlock={12}>
        <Icon
          icon={DEVICE_ICON[session.deviceType]}
          size={ICON_SIZE.lg}
          style={{ flexShrink: 0, opacity: 0.65 }}
        />
        <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
          <Flexbox horizontal align={'center'} gap={8}>
            <Text ellipsis weight={500}>
              {name}
            </Text>
            {session.isCurrent && <Tag color={'success'}>{t('profile.sessions.current')}</Tag>}
          </Flexbox>
          <Text ellipsis fontSize={12} type={'secondary'}>
            {detail}
          </Text>
        </Flexbox>
        <Button
          loading={loading}
          size="small"
          style={{ flexShrink: 0 }}
          onClick={() =>
            confirmModal({
              cancelText: t('cancel', { ns: 'common' }),
              content: session.isCurrent
                ? t('profile.sessions.revokeCurrentDescription')
                : t('profile.sessions.revokeDescription'),
              okButtonProps: { danger: true },
              okText: t('profile.sessions.revoke'),
              onOk: () => void revoke(),
              title: t('profile.sessions.revokeTitle', { name }),
            })
          }
        >
          {t('profile.sessions.revoke')}
        </Button>
      </Flexbox>
    );
  },
);

SessionRow.displayName = 'SessionRow';

/**
 * Every unexpired web and mobile-app sign-in, each with its own sign-out. Desktop and CLI
 * sign-ins are app authorizations, ended by "sign out of all devices".
 */
const SessionList = memo(() => {
  const { t } = useTranslation('auth');
  const { data, isLoading, mutate } = useClientDataSWR(SESSIONS_KEY, () =>
    userService.listSessions(),
  );

  return (
    <ProfileRow anchor={'profile-sessions'} label={t('profile.sessions.title')}>
      {isLoading || !data ? (
        <SkeletonBar height={22} width={240} />
      ) : (
        <Flexbox flex={1} style={{ minWidth: 0 }}>
          {data.map((session, index) => (
            <Fragment key={session.id}>
              {index > 0 && <Divider style={{ margin: 0 }} />}
              <SessionRow session={session} onRevoked={() => void mutate()} />
            </Fragment>
          ))}
        </Flexbox>
      )}
    </ProfileRow>
  );
});

SessionList.displayName = 'SessionList';

export default SessionList;
