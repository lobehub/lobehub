'use client';

import { Avatar, Center, createStaticStyles, Flexbox, Icon, Text } from '@lobehub/ui';
import { KeyRoundIcon } from 'lucide-react';
import { memo } from 'react';

import { ProductLogo } from '@/components/Branding';

const LOGO_SIZE = 48;

const styles = createStaticStyles(({ css, cssVar }) => ({
  connector: css`
    width: 28px;
    border-block-start: 1px dashed ${cssVar.colorBorder};
  `,
  tile: css`
    overflow: hidden;

    width: ${LOGO_SIZE}px;
    height: ${LOGO_SIZE}px;
    border: 1px solid ${cssVar.colorBorderSecondary};
    border-radius: 12px;

    background: ${cssVar.colorFillQuaternary};
  `,
}));

interface ConsentHeaderProps {
  clientDisplayName: string;
  /** Where the app sends the user back, e.g. `sheafing.com`. */
  host?: string;
  isFirstParty?: boolean;
  logoUrl?: string;
  title: string;
}

/** The two apps being connected, what is asked, and where it comes from. */
const ConsentHeader = memo<ConsentHeaderProps>(
  ({ clientDisplayName, host, isFirstParty, logoUrl, title }) => (
    <Flexbox align={'center'} gap={16}>
      <Flexbox horizontal align={'center'} gap={10}>
        <Center className={styles.tile}>
          {logoUrl ? (
            <Avatar
              alt={clientDisplayName}
              avatar={logoUrl}
              shape={'square'}
              size={LOGO_SIZE - 2}
            />
          ) : isFirstParty ? (
            <ProductLogo size={32} />
          ) : (
            <Icon icon={KeyRoundIcon} size={22} />
          )}
        </Center>
        {!isFirstParty && (
          <>
            <div className={styles.connector} />
            <Center className={styles.tile}>
              <ProductLogo size={32} />
            </Center>
          </>
        )}
      </Flexbox>
      <Flexbox align={'center'} gap={4}>
        <Text as={'h1'} fontSize={20} style={{ margin: 0, textAlign: 'center' }} weight={600}>
          {title}
        </Text>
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
