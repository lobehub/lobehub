'use client';

import { Avatar, Button, createStaticStyles, Flexbox, Skeleton, Text } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useSession } from '@/libs/better-auth/auth-client';

import { useInteractionDetails } from '../useInteractionDetails';

const styles = createStaticStyles(({ css, cssVar }) => ({
  row: css`
    padding-block: 12px;
    padding-inline: 14px;
    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: 12px;
  `,
}));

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
    <Flexbox horizontal align={'center'} className={styles.row} gap={12}>
      {isPending || !user ? (
        <>
          <Skeleton.Avatar size={32} />
          <Skeleton paragraph={false} style={{ flex: 1 }} />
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
