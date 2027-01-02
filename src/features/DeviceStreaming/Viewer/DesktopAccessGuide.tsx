import { ICON_DISPLAY_SIZE } from '@lobechat/const/iconSize';
import { Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { type LucideIcon, MonitorCheckIcon, MonitorCogIcon, MonitorXIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

const styles = stylex.create({
  code: {
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '28px',
    fontVariantNumeric: 'tabular-nums',
    letterSpacing: '0.2em',
  },
  content: { maxWidth: '360px' },
  steps: {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    margin: 0,
    paddingBlock: 0,
    paddingInlineEnd: 0,
    paddingInlineStart: '20px',
    lineHeight: 1.6,
    color: cssVar.colorText,
    textAlign: 'start',
    listStyleType: 'decimal',
  },
});

export type DesktopAccess = 'consent' | 'denied' | 'screenRecording';

const ICONS: Record<DesktopAccess, LucideIcon> = {
  consent: MonitorCheckIcon,
  denied: MonitorXIcon,
  screenRecording: MonitorCogIcon,
};

interface DesktopAccessGuideProps {
  access: DesktopAccess;
  /** The six digits the person at the Mac compares with this screen, while they do. */
  code?: string;
  deviceName: string;
  onRetry: () => void;
}

/** Six digits as two groups of three, the way they are read aloud. */
const groupCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;

const DesktopAccessGuide = ({
  access,
  code,
  deviceName: name,
  onRetry,
}: DesktopAccessGuideProps) => {
  const { t } = useTranslation('device');
  const comparing = access === 'consent' && !!code;

  const steps = {
    consent: comparing
      ? [t('streaming.access.consent.stepCompare', { name })]
      : [t('streaming.access.consent.stepFind'), t('streaming.access.consent.stepAllow')],
    denied: [],
    screenRecording: [
      t('streaming.access.screenRecording.stepFind'),
      t('streaming.access.screenRecording.stepAllow'),
      t('streaming.access.screenRecording.stepRetry'),
    ],
  }[access];

  return (
    <>
      <Icon
        icon={ICONS[access]}
        size={ICON_DISPLAY_SIZE.xs}
        style={{ color: cssVar.colorTextTertiary }}
      />
      <Flexbox gap={12} {...stylex.props(styles.content)}>
        <Text weight={600}>
          {comparing
            ? t('streaming.access.consent.compareTitle', { name })
            : t(`streaming.access.${access}.title`, { name })}
        </Text>
        {comparing && (
          <Text aria-label={code} {...stylex.props(styles.code)}>
            {groupCode(code)}
          </Text>
        )}
        {steps.length > 0 && (
          <ol {...stylex.props(styles.steps)}>
            {steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        )}
        {access === 'consent' && (
          <Text fontSize={12} type={'secondary'}>
            {t('streaming.access.consent.expires')}
          </Text>
        )}
        {access === 'denied' && <Text type={'secondary'}>{t('streaming.access.denied.desc')}</Text>}
      </Flexbox>
      {access !== 'consent' && (
        <Button type={'primary'} onClick={onRetry}>
          {t(access === 'denied' ? 'streaming.access.denied.retry' : 'streaming.access.retry')}
        </Button>
      )}
    </>
  );
};

export default DesktopAccessGuide;
