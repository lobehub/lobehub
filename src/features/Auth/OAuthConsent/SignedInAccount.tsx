'use client';

import { Avatar, Block, Flexbox, Skeleton, Text } from '@lobehub/ui';
import { memo } from 'react';

import { useSession } from '@/libs/better-auth/auth-client';

/** The account the authorization runs as, so the user can tell they are on the right one. */
const SignedInAccount = memo(() => {
  const { data: session, isPending } = useSession();
  const isUserStateInit = !isPending && !!session;
  const nickName = session?.user?.name || '';

  return (
    <Block padding={16} variant={'outlined'}>
      {isUserStateInit ? (
        <Flexbox horizontal align={'center'} gap={16}>
          <Avatar alt={nickName} avatar={session?.user?.image || ''} shape={'square'} size={40} />
          <Text fontSize={18} weight={500}>
            {nickName}
          </Text>
        </Flexbox>
      ) : (
        <Flexbox horizontal gap={16}>
          <Skeleton.Avatar shape={'square'} size={40} />
          <Skeleton height={36} />
        </Flexbox>
      )}
    </Block>
  );
});

SignedInAccount.displayName = 'SignedInAccount';

export default SignedInAccount;
