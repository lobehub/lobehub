'use client';

import type { DeviceScope, DeviceVisibility } from '@lobechat/types';
import { Button, createModal, Flexbox, Text, useModalContext } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { t } from 'i18next';
import { useTranslation } from 'react-i18next';

import { BindAgentSection } from './BindAgentSection';

const styles = stylex.create({
  body: {
    paddingBlockStart: '8px',
    paddingBlockEnd: '20px',
    paddingInline: 24,
  },
  footer: {
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    paddingBlock: 14,
    paddingInline: 24,
  },
});

export interface OpenBindAgentModalOptions {
  deviceEnrollerId?: string;
  deviceId: string;
  deviceName?: string | null;
  deviceVisibility?: DeviceVisibility;
  excludeAgentIds?: ReadonlySet<string>;
  scope: DeviceScope;
}

const BindAgentModalContent = ({
  deviceEnrollerId,
  deviceId,
  deviceName,
  deviceVisibility,
  excludeAgentIds,
  scope,
}: OpenBindAgentModalOptions) => {
  const { t: tSetting } = useTranslation(['setting', 'common']);
  const { close } = useModalContext();

  return (
    <Flexbox>
      <Flexbox gap={14} {...stylex.props(styles.body)}>
        <Text fontSize={13} type={'secondary'}>
          {tSetting('devices.bindAgent.modalDesc', {
            device: deviceName || deviceId,
          })}
        </Text>
        <BindAgentSection
          hideLabel
          deviceEnrollerId={deviceEnrollerId}
          deviceId={deviceId}
          deviceName={deviceName || deviceId}
          deviceVisibility={deviceVisibility}
          excludeAgentIds={excludeAgentIds}
          scope={scope}
          onBound={() => close()}
          onLeave={() => close()}
        />
      </Flexbox>
      <Flexbox horizontal justify={'flex-end'} {...stylex.props(styles.footer)}>
        <Button onClick={() => close()}>{tSetting('common:cancel')}</Button>
      </Flexbox>
    </Flexbox>
  );
};

export const openBindAgentModal = (options: OpenBindAgentModalOptions) =>
  createModal({
    content: <BindAgentModalContent {...options} />,
    footer: null,
    maskClosable: true,
    styles: { content: { padding: 0 } },
    title: t('devices.bindAgent.modalTitle', { ns: 'setting' }),
    width: 'min(90vw, 480px)',
  });
