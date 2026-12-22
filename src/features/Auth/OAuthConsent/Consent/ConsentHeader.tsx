'use client';

import { ICON_DISPLAY_SIZE, ICON_SIZE } from '@lobechat/const/iconSize';
import { Avatar, Center, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { KeyRoundIcon } from 'lucide-react';
import { memo, type ReactNode } from 'react';

import { ProductLogo } from '@/components/Branding';

const LOGO_SIZE = ICON_DISPLAY_SIZE.lg;
/** Size of a logo drawn inside the tile, leaving its padding around it. */
const INNER_LOGO_SIZE = ICON_DISPLAY_SIZE.sm;

const styles = stylex.create({
  connector: {
    width: '28px',
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'dashed',
    borderBlockStartColor: cssVar.colorBorder,
  },
  tile: {
    overflow: 'hidden',
    // StyleX only compiles literals here: this is ICON_DISPLAY_SIZE.lg.
    width: '48px',
    height: '48px',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: '12px',
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
});

interface ConsentHeaderProps {
  clientDisplayName: string;
  /** A line under the title saying what the page asks; shown above the host. */
  description?: ReactNode;
  /** Where the app sends the user back, e.g. `sheafing.com`. */
  host?: string;
  isFirstParty?: boolean;
  logoUrl?: string;
  title: string;
}

/** The two apps being connected, what is asked, and where it comes from. */
const ConsentHeader = memo<ConsentHeaderProps>(
  ({ clientDisplayName, description, host, isFirstParty, logoUrl, title }) => (
    <Flexbox align={'center'} gap={16}>
      <Flexbox horizontal align={'center'} gap={10}>
        <Center {...stylex.props(styles.tile)}>
          {logoUrl ? (
            <Avatar
              alt={clientDisplayName}
              avatar={logoUrl}
              shape={'square'}
              size={LOGO_SIZE - 2}
            />
          ) : isFirstParty ? (
            <ProductLogo size={INNER_LOGO_SIZE} />
          ) : (
            <Icon icon={KeyRoundIcon} size={ICON_SIZE.xxl} />
          )}
        </Center>
        {!isFirstParty && (
          <>
            <div {...stylex.props(styles.connector)} />
            <Center {...stylex.props(styles.tile)}>
              <ProductLogo size={INNER_LOGO_SIZE} />
            </Center>
          </>
        )}
      </Flexbox>
      <Flexbox align={'center'} gap={4}>
        <Text as={'h1'} fontSize={20} style={{ margin: 0, textAlign: 'center' }} weight={600}>
          {title}
        </Text>
        {description && (
          <Text
            fontSize={14}
            style={{ lineHeight: 1.6, maxWidth: 360, textAlign: 'center' }}
            type={'secondary'}
          >
            {description}
          </Text>
        )}
        {host && (
          <Text fontSize={13} type={'secondary'}>
            {host}
          </Text>
        )}
      </Flexbox>
    </Flexbox>
  ),
);

ConsentHeader.displayName = 'ConsentHeader';

export default ConsentHeader;
