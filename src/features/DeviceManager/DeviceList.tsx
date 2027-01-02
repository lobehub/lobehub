'use client';

import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

const styles = stylex.create({
  frame: {
    overflow: 'hidden',
    minWidth: '0',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorBgContainer,
    backgroundImage: 'none',
  },
  // Same column tracks as `DeviceListRow` so the column header aligns to the pixel.
  header: {
    display: {
      'default': 'none',
      '@container device-list (min-width: 720px)': 'grid',
    },
    gridTemplateColumns: 'minmax(0, 1fr) 168px 140px 32px',
    columnGap: '16px',
    alignItems: 'center',
    paddingBlock: '8px',
    paddingInline: '16px',
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
    fontSize: '12px',
    fontWeight: 500,
    lineHeight: '18px',
    color: cssVar.colorTextTertiary,
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  headerWithEnroller: {
    gridTemplateColumns: 'minmax(0, 1fr) 168px 140px 64px',
  },
  host: {
    containerName: 'device-list',
    containerType: 'inline-size',
    minWidth: '0',
  },
});

interface DeviceListProps {
  children: ReactNode;
  /** Reserve trailing space for workspace enroller avatars so columns stay aligned. */
  showEnroller?: boolean;
}

/**
 * Compact, fixed-column list container for `DeviceListRow` items and the list
 * skeleton. Every row shares the exact same grid tracks on desktop so status
 * and load columns align vertically regardless of per-device badges or actions.
 */
const DeviceList = ({ children, showEnroller = false }: DeviceListProps) => {
  const { t } = useTranslation('setting');

  return (
    <div {...stylex.props(styles.host)}>
      <div {...stylex.props(styles.frame)} data-testid={'device-list-view'}>
        <div
          aria-hidden
          {...stylex.props(styles.header, showEnroller && styles.headerWithEnroller)}
        >
          <span>{t('devices.list.columns.device')}</span>
          <span>{t('devices.list.columns.status')}</span>
          <span>{t('devices.list.columns.load')}</span>
          <span />
        </div>
        {children}
      </div>
    </div>
  );
};

export default DeviceList;
