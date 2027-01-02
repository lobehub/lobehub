'use client';

import { Button, Flexbox } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import useSWR from 'swr';

import Loading from '@/components/Loading/BrandTextLoading';
import { useSession } from '@/libs/better-auth/auth-client';
import { messengerKeys } from '@/libs/swr/keys';
import { messengerService } from '@/services/messenger';
import { messengerActions, messengerSelectors, useMessengerStore } from '@/store/messenger';

import { type MessengerPlatform } from '../constants';
import { getMessengerErrorMessage } from '../i18n';
import Body from './Body';
import { Heading, IconRow, styles } from './Body/shared';

const isSupportedPlatform = (value: string): value is MessengerPlatform =>
  value === 'telegram' || value === 'slack' || value === 'discord';

const MessengerVerifyPage = memo(() => {
  const { t } = useTranslation('messenger');
  const [searchParams] = useSearchParams();

  const randomId = searchParams.get('random_id') ?? '';
  const imType = searchParams.get('im_type') ?? '';
  const platform = isSupportedPlatform(imType) ? imType : null;

  const { data: session, isPending: sessionPending } = useSession();
  const isSignedIn = !!session?.user;

  // Used in the success state to deep-link the user back to the bot.
  messengerActions.useFetchPlatforms();
  const platforms = useMessengerStore(messengerSelectors.platforms);

  const tokenSWR = useSWR(randomId && isSignedIn ? messengerKeys.peek(randomId) : null, async () =>
    messengerService.peekLinkToken(randomId),
  );

  const tokenStatus = tokenSWR.data?.status;
  const activeToken = tokenSWR.data?.status === 'active' ? tokenSWR.data : null;
  const consumedToken = tokenSWR.data?.status === 'consumed' ? tokenSWR.data : null;

  // Refresh-friendly: if the user already has a link for *this* (platform,
  // tenant) pair, skip the token flow entirely and jump to the success state.
  // Without this, refreshing the page after a successful link looks like an
  // expired-token error (the random_id token gets consumed on confirm).
  //
  // Scoping by tenant is critical for Slack multi-workspace: a user already
  // linked to workspace A must not short-circuit when verifying workspace B,
  // otherwise confirmLink for B never runs. We prefer the live token's
  // tenantId; if the token was already consumed we use the consumed-marker's
  // tenantId so the success state still scopes correctly. Falling back to
  // an unscoped (`__any__`) lookup is reserved for the genuine expired case.
  const tokenResolved = !tokenSWR.isLoading;
  const scopedTenantId = activeToken?.tenantId ?? consumedToken?.tenantId;
  const tokenScopeKey =
    tokenStatus === 'active' || tokenStatus === 'consumed' ? (scopedTenantId ?? '') : '__any__';
  const existingLinkSWR = useSWR(
    isSignedIn && tokenResolved && platform ? messengerKeys.myLink(platform, tokenScopeKey) : null,
    async () =>
      messengerService.getMyLink(
        platform!,
        tokenStatus === 'active' || tokenStatus === 'consumed' ? scopedTenantId : undefined,
      ),
  );

  if (!randomId) {
    return (
      <Flexbox align="center" className={stylex.props(styles.card).className} gap={24}>
        <Heading subtitle={t('verify.error.missingToken')} title={t('verify.error.title')} />
      </Flexbox>
    );
  }

  if (
    sessionPending ||
    // Wait for the token peek so the existing-link lookup below can scope by
    // tenantId (otherwise a Slack workspace-A link short-circuits workspace-B
    // verification). isSignedIn is required for tokenSWR to fire at all.
    (isSignedIn && tokenSWR.isLoading) ||
    existingLinkSWR.isLoading
  ) {
    return <Loading debugId="MessengerVerify" />;
  }

  const signInUrl = `/signin?callbackUrl=${encodeURIComponent(
    `/verify-im?${searchParams.toString()}`,
  )}`;

  if (!isSignedIn) {
    return (
      <Flexbox align="center" className={stylex.props(styles.card).className} gap={32}>
        {platform && <IconRow platform={platform} />}
        <Heading subtitle={t('verify.signInRequired')} title={t('verify.confirm.title')} />
        <Button block href={signInUrl} size="large" variant="primary">
          {t('verify.signInCta')}
        </Button>
      </Flexbox>
    );
  }

  if (!platform) {
    return (
      <Flexbox align="center" className={stylex.props(styles.card).className} gap={24}>
        <Heading subtitle={t('verify.error.expired')} title={t('verify.error.title')} />
      </Flexbox>
    );
  }

  // No active token. Two sub-cases the user needs to tell apart:
  // - `consumed`: a previous confirmLink succeeded and burned the token.
  //   If the current account has the matching link, fall through to the
  //   body's success state (refresh-after-link). Otherwise the user is
  //   signed into a different LobeHub account than the one they linked
  //   with — surface the dedicated "alreadyConsumed" copy so they know
  //   the link did succeed (and they need to switch accounts).
  // - `expired`: TTL ran out before binding. Show the existing copy.
  if (!existingLinkSWR.data && tokenStatus !== 'active') {
    if (tokenSWR.error) {
      return (
        <Flexbox align="center" className={stylex.props(styles.card).className} gap={24}>
          <Heading
            subtitle={getMessengerErrorMessage(tokenSWR.error, t, 'verify.error.expired')}
            title={t('verify.error.title')}
          />
        </Flexbox>
      );
    }

    if (tokenStatus === 'consumed') {
      return (
        <Flexbox align="center" className={stylex.props(styles.card).className} gap={24}>
          <Heading
            subtitle={t('verify.error.alreadyConsumed')}
            title={t('verify.error.alreadyConsumedTitle')}
          />
        </Flexbox>
      );
    }

    return (
      <Flexbox align="center" className={stylex.props(styles.card).className} gap={24}>
        <Heading subtitle={t('verify.error.expired')} title={t('verify.error.title')} />
      </Flexbox>
    );
  }

  const platformMeta = platforms?.find(
    (p) =>
      p.id ===
      (existingLinkSWR.data?.platform ??
        activeToken?.platform ??
        consumedToken?.platform ??
        platform),
  );
  const lobeAccount = session?.user?.email ?? session?.user?.name ?? '';
  const userAvatar = session?.user?.image ?? undefined;

  return (
    <Body
      existingLink={existingLinkSWR.data ?? null}
      lobeAccount={lobeAccount}
      platform={platform}
      platformMeta={platformMeta}
      randomId={randomId}
      signInUrl={signInUrl}
      tokenData={activeToken}
      userAvatar={userAvatar}
    />
  );
});

MessengerVerifyPage.displayName = 'MessengerVerifyPage';

export default MessengerVerifyPage;
