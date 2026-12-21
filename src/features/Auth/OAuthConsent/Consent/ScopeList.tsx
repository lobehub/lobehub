'use client';

import { Center, createStaticStyles, Flexbox, Icon, Text } from '@lobehub/ui';
import {
  BotIcon,
  CheckCheckIcon,
  KeyRoundIcon,
  type LucideIcon,
  PlayIcon,
  RefreshCwIcon,
  SparklesIcon,
  UserRoundIcon,
  WrenchIcon,
} from 'lucide-react';
import { BRANDING_NAME } from '@lobechat/business-const';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ScopeItem, ScopeItemIcon } from './scopeItems';

const ICONS: Record<ScopeItemIcon, LucideIcon> = {
  acceptance: CheckCheckIcon,
  agent: BotIcon,
  generation: SparklesIcon,
  identity: UserRoundIcon,
  keepAlive: RefreshCwIcon,
  other: KeyRoundIcon,
  run: PlayIcon,
  sync: RefreshCwIcon,
  tool: WrenchIcon,
};

const styles = createStaticStyles(({ css, cssVar }) => ({
  code: css`
    font-family: ${cssVar.fontFamilyCode};
    font-size: 11px;
    color: ${cssVar.colorTextQuaternary};
  `,
  icon: css`
    flex: none;

    width: 32px;
    height: 32px;
    border-radius: 8px;

    color: ${cssVar.colorTextSecondary};

    background: ${cssVar.colorFillTertiary};
  `,
  row: css`
    padding-block: 12px;

    & + & {
      border-block-start: 1px solid ${cssVar.colorBorderSecondary};
    }
  `,
}));

interface ScopeListProps {
  clientDisplayName: string;
  items: ScopeItem[];
}

/** What the app may do once authorized: one row per permission, icon, title and detail. */
const ScopeList = memo<ScopeListProps>(({ clientDisplayName, items }) => {
  const { t } = useTranslation('oauth');

  return (
    <Flexbox data-testid="oauth-consent-scopes">
      {items.map((item) => (
        <Flexbox horizontal align={'flex-start'} className={styles.row} gap={12} key={item.key}>
          <Center className={styles.icon}>
            <Icon icon={ICONS[item.icon]} size={16} />
          </Center>
          <Flexbox gap={2} style={{ minWidth: 0, paddingTop: 1 }}>
            <Text fontSize={14} style={{ lineHeight: 1.45 }}>
              {t(item.titleKey, {
                clientName: clientDisplayName,
                defaultValue: item.key,
                productName: BRANDING_NAME,
              })}
            </Text>
            {item.detailKey && (
              <Text fontSize={12} style={{ lineHeight: 1.45 }} type={'secondary'}>
                {t(item.detailKey, { clientName: clientDisplayName, productName: BRANDING_NAME })}
              </Text>
            )}
            {item.code && <span className={styles.code}>{item.code}</span>}
          </Flexbox>
        </Flexbox>
      ))}
    </Flexbox>
  );
});

ScopeList.displayName = 'ScopeList';

export default ScopeList;
