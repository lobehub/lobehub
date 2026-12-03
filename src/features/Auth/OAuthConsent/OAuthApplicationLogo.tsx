import {
  Avatar,
  Center,
  createStaticStyles,
  cssVar,
  Flexbox,
  FluentEmoji,
  Icon,
} from '@lobehub/ui';
import { Link2Icon } from 'lucide-react';
import React, { memo } from 'react';

import { ProductLogo } from '@/components/Branding';
import { ICON_DISPLAY_SIZE } from '@/const/iconSize';

const styles = createStaticStyles(({ css, cssVar }) => ({
  connector: css`
    width: 40px;
    height: 40px;

    @media (width <= 768px) {
      width: 32px;
      height: 32px;
    }
  `,
  connectorLine: css`
    width: 24px;
    height: 1px;
    background-color: ${cssVar.colorBorderSecondary};

    @media (width <= 768px) {
      width: 24px;
    }
  `,
}));

interface OAuthApplicationLogoProps {
  clientDisplayName: string;
  isFirstParty?: boolean;
  logoUrl?: string;
  size?: number;
}

const OAuthApplicationLogo = memo<OAuthApplicationLogoProps>(
  ({ isFirstParty, clientDisplayName, logoUrl, size = ICON_DISPLAY_SIZE.xl }) => {
    return isFirstParty ? (
      <Center>
        <Avatar alt={clientDisplayName} avatar={logoUrl!} shape={'square'} size={size} />
      </Center>
    ) : (
      <Flexbox horizontal align={'center'} gap={8} justify={'center'}>
        {logoUrl ? (
          <Avatar alt={clientDisplayName} avatar={logoUrl} size={size} />
        ) : (
          <FluentEmoji emoji={'🔐'} size={size} />
        )}
        <div className={styles.connectorLine} />
        <Center className={styles.connector}>
          <Icon icon={Link2Icon} style={{ color: cssVar.colorTextSecondary, fontSize: 20 }} />
        </Center>
        <div className={styles.connectorLine} />
        <ProductLogo size={size} />
      </Flexbox>
    );
  },
);

export default OAuthApplicationLogo;
