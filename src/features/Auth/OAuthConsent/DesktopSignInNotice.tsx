'use client';

import { ICON_SIZE } from '@lobechat/const/iconSize';
import { Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { TriangleAlertIcon } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

const styles = stylex.create({
  box: {
    paddingBlock: '10px',
    paddingInline: '12px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorWarningBorder,
    borderRadius: '10px',
    backgroundColor: cssVar.colorWarningBg,
    backgroundImage: 'none',
  },
  icon: {
    flex: 'none',
    marginBlockStart: '2px',
    color: cssVar.colorWarning,
  },
});

interface DesktopSignInNoticeProps {
  clientDisplayName: string;
}

/**
 * The sign-in of a desktop app, or of a program on this computer, can be started by anyone who opens
 * this link, so the user is told to go on only if they started it from the app themselves.
 */
const DesktopSignInNotice = memo<DesktopSignInNoticeProps>(({ clientDisplayName }) => {
  const { t } = useTranslation('oauth');

  return (
    <Flexbox horizontal align={'flex-start'} gap={8} role={'note'} {...stylex.props(styles.box)}>
      <span {...stylex.props(styles.icon)}>
        <Icon icon={TriangleAlertIcon} size={ICON_SIZE.sm} />
      </span>
      <Text fontSize={12} style={{ lineHeight: 1.6 }} type={'secondary'}>
        {t('desktop.notice', { clientName: clientDisplayName })}
      </Text>
    </Flexbox>
  );
});

DesktopSignInNotice.displayName = 'DesktopSignInNotice';

export default DesktopSignInNotice;
