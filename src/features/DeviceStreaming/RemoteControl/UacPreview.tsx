'use client';

import { ICON_SIZE } from '@lobechat/const/iconSize';
import { Flexbox, Icon, Text } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { MonitorSmartphoneIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

// Windows' own prompt, as it looks for a program without a signature: dark, a yellow header and
// "Unknown publisher". Fixed colours: it shows Windows, not LobeHub's theme.
const styles = stylex.create({
  body: { gap: 10, paddingBlock: 10, paddingInline: 10 },
  buttons: { gap: 8, justifyContent: 'flex-end', paddingBlockEnd: 10, paddingInline: 10 },
  frame: {
    backgroundColor: '#1f1f1f',
    borderColor: '#3a3a3a',
    borderRadius: 8,
    borderStyle: 'solid',
    borderWidth: 1,
    color: '#ffffff',
    fontSize: 12,
    overflow: 'hidden',
  },
  header: { backgroundColor: '#5c4a12', color: '#f3e3b0', paddingBlock: 6, paddingInline: 10 },
  icon: {
    alignItems: 'center',
    backgroundColor: '#333333',
    borderRadius: 6,
    display: 'flex',
    flexShrink: 0,
    height: 28,
    justifyContent: 'center',
    width: 28,
  },
  no: { backgroundColor: '#3a3a3a', borderRadius: 4, paddingBlock: 3, paddingInline: 18 },
  // The button to press, ringed in the warning colour.
  yes: {
    backgroundColor: '#4cc2ff',
    borderRadius: 4,
    color: '#000000',
    outlineColor: '#ffb224',
    outlineOffset: 3,
    outlineStyle: 'solid',
    outlineWidth: 2,
    paddingBlock: 3,
    paddingInline: 18,
  },
});

/** A picture of the UAC prompt that comes next, so the person knows it and where to click. */
const UacPreview = () => {
  const { t } = useTranslation('device');
  return (
    <div aria-hidden {...stylex.props(styles.frame)}>
      <div {...stylex.props(styles.header)}>{t('streaming.remoteControl.uac.title')}</div>
      <Flexbox horizontal align={'center'} {...stylex.props(styles.body)}>
        <div {...stylex.props(styles.icon)}>
          <Icon icon={MonitorSmartphoneIcon} size={ICON_SIZE.md} />
        </div>
        <Flexbox gap={2}>
          <Text fontSize={13} style={{ color: '#ffffff' }}>
            {t('streaming.remoteControl.uac.question')}
          </Text>
          <Text fontSize={12} style={{ color: '#bbbbbb' }}>
            lobehub-remote-control.exe
          </Text>
          <Text fontSize={12} style={{ color: '#888888' }}>
            {t('streaming.remoteControl.uac.publisher')}
          </Text>
        </Flexbox>
      </Flexbox>
      <Flexbox horizontal {...stylex.props(styles.buttons)}>
        <span {...stylex.props(styles.yes)}>{t('streaming.remoteControl.uac.yes')}</span>
        <span {...stylex.props(styles.no)}>{t('streaming.remoteControl.uac.no')}</span>
      </Flexbox>
    </div>
  );
};

export default UacPreview;
