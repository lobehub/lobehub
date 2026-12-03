'use client';

import { Button, createStaticStyles, cssVar, Flexbox, Icon, Text } from '@lobehub/ui';
import { CircleAlertIcon } from 'lucide-react';
import { memo, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';

const styles = createStaticStyles(({ css }) => ({
  detail: css`
    overflow: auto;

    margin: 0;
    padding-block: 8px;
    padding-inline: 10px;
    border-radius: ${cssVar.borderRadius};

    font-family: ${cssVar.fontFamilyCode};
    font-size: 12px;
    line-height: 1.5;
    color: ${cssVar.colorTextSecondary};
    word-break: break-all;
    white-space: pre-wrap;

    background: ${cssVar.colorFillQuaternary};
  `,
}));

/**
 * The lightweight error row: one quiet line — an icon, a short human summary,
 * and the raw provider detail folded behind a toggle — instead of a red panel
 * with the technical message dumped in.
 */
export const ErrorLine = memo<{ detail?: ReactNode; summary: ReactNode }>(({ summary, detail }) => {
  const { t } = useTranslation('dashboard');
  const [open, setOpen] = useState(false);

  return (
    <Flexbox gap={4}>
      <Flexbox horizontal align={'center'} gap={6} wrap={'wrap'}>
        <Icon color={cssVar.colorError} icon={CircleAlertIcon} size={ICON_SIZE.xs} />
        <Text fontSize={12} style={{ flex: 1, minWidth: 0 }} type={'secondary'}>
          {summary}
        </Text>
        {detail && (
          <Button size={'small'} variant={'ghost'} onClick={() => setOpen((value) => !value)}>
            {open ? t('error.hideDetails') : t('error.showDetails')}
          </Button>
        )}
      </Flexbox>
      {open && detail && (
        <pre data-error-detail className={styles.detail}>
          {detail}
        </pre>
      )}
    </Flexbox>
  );
});

ErrorLine.displayName = 'DashboardErrorLine';
