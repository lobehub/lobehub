'use client';

import { Button, Flexbox, Text, Tooltip } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import { openCodexSignInModal } from './CodexSignInModal';
import type { CodexLoginControl } from './useCodexLoginControl';

const styles = stylex.create({
  dot: (color: string) => ({
    flex: 'none',
    width: '8px',
    height: '8px',
    borderRadius: '50%',
    backgroundColor: color,
  }),
});

/** The state of the Codex login LobeHub keeps, with the sign-in it needs, as one table cell. */
const CodexLoginStatus = ({ login }: { login: Pick<CodexLoginControl, 'account'> }) => {
  const { t } = useTranslation('chat');
  const { account } = login;

  const signIn = (!account || account.expired) && (
    <Button
      size={'small'}
      style={{ flex: 'none' }}
      variant={account ? 'secondary' : 'primary'}
      onClick={(e) => {
        // The row around it opens the account's panel.
        e.stopPropagation();
        openCodexSignInModal();
      }}
    >
      {t(account ? 'codexLogin.signInAgain' : 'codexLogin.signIn')}
    </Button>
  );
  if (!account) return signIn;

  return (
    <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
      <Tooltip title={account.expired ? undefined : t('codexLogin.status.desc')}>
        <Flexbox horizontal align={'center'} gap={8} style={{ minWidth: 0 }}>
          <span
            aria-hidden
            {...stylex.props(
              styles.dot(account.expired ? cssVar.colorWarning : cssVar.colorSuccess),
            )}
          />
          <Text ellipsis fontSize={12} type={account.expired ? 'warning' : 'secondary'}>
            {t(account.expired ? 'codexLogin.status.expired' : 'codexLogin.status.signedIn')}
          </Text>
        </Flexbox>
      </Tooltip>
      {signIn}
    </Flexbox>
  );
};

export default CodexLoginStatus;
