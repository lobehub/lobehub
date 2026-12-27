import { Button, createModal, ModalFooter, Text, useModalContext } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { t } from 'i18next';
import { useTranslation } from 'react-i18next';

const styles = stylex.create({
  body: { paddingBlockEnd: 24, paddingBlockStart: 12, paddingInline: 16 },
});

const LegacyPasskeysNotice = () => {
  const { t } = useTranslation(['auth', 'common']);
  const { close } = useModalContext();

  return (
    <>
      <Text as={'div'} {...stylex.props(styles.body)}>
        {t('profile.passkey.legacy.suggest.description')}
      </Text>
      <ModalFooter>
        <Button variant={'primary'} onClick={close}>
          {t('gotIt', { ns: 'common' })}
        </Button>
      </ModalFooter>
    </>
  );
};

/** Suggests deleting the legacy passkeys from the list, when there are several to choose from. */
export const openLegacyPasskeysNotice = () =>
  createModal({
    content: <LegacyPasskeysNotice />,
    styles: { content: { padding: 0 } },
    title: t('profile.passkey.legacy.suggest.title', { ns: 'auth' }),
    width: 420,
  });
