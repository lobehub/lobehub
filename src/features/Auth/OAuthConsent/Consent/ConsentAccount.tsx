'use client';

import { Avatar, Button, Flexbox, Skeleton, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useSession } from '@/libs/better-auth/auth-client';

import { useInteractionDetails } from '../useInteractionDetails';

const styles = stylex.create({
  row: {
    paddingBlock: '12px',
    paddingInline: '14px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '12px',
  },
});

interface ConsentAccountProps {
  disabled?: boolean;
  onSwitch: () => void;
  switching?: boolean;
  uid: string;
}

/**
 * The account the authorization runs as, with a way to change it in place.
 * "Switch" signs out and restarts the same authorization; it is hidden where
 * the server says that cannot be done.
 */
const ConsentAccount = memo<ConsentAccountProps>(({ disabled, onSwitch, switching, uid }) => {
  const { t } = useTranslation('oauth');
  const { data: session, isPending } = useSession();
  const { data: details } = useInteractionDetails(uid);

  const user = session?.user;
  const name = user?.name || user?.email || '';

  return (
    <Flexbox horizontal align={'center'} gap={12} {...stylex.props(styles.row)}>
      {isPending || !user ? (
        <>
          <Skeleton.Avatar size={32} />
          <Skeleton.Text rows={2} style={{ flex: 1 }} width={['40%', '60%']} />
        </>
      ) : (
        <>
          <Avatar alt={name} avatar={user.image || name} size={32} />
          <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
            <Text ellipsis weight={500}>
              {name}
            </Text>
            <Text ellipsis fontSize={12} type={'secondary'}>
              {user.email && user.email !== name ? user.email : t('consent.account.signedIn')}
            </Text>
          </Flexbox>
        </>
      )}
      {details?.canSwitchAccount && (
        <form
          action={`/oidc/app-sign-in/${encodeURIComponent(uid)}/switch-account`}
          method="post"
          onSubmit={onSwitch}
        >
          <Button
            data-testid="oauth-switch-account"
            disabled={disabled}
            htmlType="submit"
            loading={switching}
            size={'small'}
            variant={'text'}
          >
            {t('consent.account.switch')}
          </Button>
        </form>
      )}
    </Flexbox>
  );
});

ConsentAccount.displayName = 'ConsentAccount';

export default ConsentAccount;
