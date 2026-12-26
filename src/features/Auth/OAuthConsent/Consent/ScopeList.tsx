'use client';

import { BRANDING_NAME } from '@lobechat/business-const';
import { ICON_SIZE } from '@lobechat/const/iconSize';
import { Center, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ActivityIcon,
  BarChart3Icon,
  BookOpenIcon,
  BotIcon,
  CheckCheckIcon,
  CpuIcon,
  FileTextIcon,
  FlaskConicalIcon,
  FolderIcon,
  FolderKanbanIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  LayoutGridIcon,
  type LucideIcon,
  MessageSquareIcon,
  MonitorIcon,
  PaletteIcon,
  PlayIcon,
  PlugIcon,
  RefreshCwIcon,
  Share2Icon,
  ShieldCheckIcon,
  SparklesIcon,
  Trash2Icon,
  UserRoundIcon,
  UsersRoundIcon,
  WrenchIcon,
} from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import type { ScopeItem, ScopeItemIcon } from './scopeItems';

const ICONS: Record<ScopeItemIcon, LucideIcon> = {
  acceptance: CheckCheckIcon,
  agent: BotIcon,
  artboard: PaletteIcon,
  artifact: LayoutGridIcon,
  bot: MessageSquareIcon,
  chat: MessageSquareIcon,
  dashboard: LayoutDashboardIcon,
  device: MonitorIcon,
  document: FileTextIcon,
  eval: FlaskConicalIcon,
  file: FolderIcon,
  generation: SparklesIcon,
  identity: UserRoundIcon,
  keepAlive: RefreshCwIcon,
  knowledge: BookOpenIcon,
  mcp: PlugIcon,
  model: CpuIcon,
  oauth_app: ShieldCheckIcon,
  other: KeyRoundIcon,
  project: FolderKanbanIcon,
  run: PlayIcon,
  share: Share2Icon,
  sync: RefreshCwIcon,
  tool: WrenchIcon,
  trace: ActivityIcon,
  trash: Trash2Icon,
  usage: BarChart3Icon,
  user: UserRoundIcon,
  widget: LayoutGridIcon,
  workspace: UsersRoundIcon,
};

const styles = stylex.create({
  code: {
    fontFamily: cssVar.fontFamilyCode,
    fontSize: '11px',
    color: cssVar.colorTextQuaternary,
  },
  icon: {
    flex: 'none',
    width: '32px',
    height: '32px',
    borderRadius: '8px',
    color: cssVar.colorTextSecondary,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
  divided: {
    borderBlockStartWidth: '1px',
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
  row: {
    paddingBlock: '12px',
  },
});

interface ScopeListProps {
  clientDisplayName: string;
  items: ScopeItem[];
}

/** What the app may do once authorized: one row per permission, icon, title and detail. */
const ScopeList = memo<ScopeListProps>(({ clientDisplayName, items }) => {
  const { t } = useTranslation('oauth');

  return (
    <Flexbox data-testid="oauth-consent-scopes">
      {items.map((item, index) => (
        <Flexbox
          horizontal
          align={'flex-start'}
          gap={12}
          key={item.key}
          {...stylex.props(styles.row, index > 0 && styles.divided)}
        >
          <Center {...stylex.props(styles.icon)}>
            <Icon icon={ICONS[item.icon]} size={ICON_SIZE.md} />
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
            {item.code && <span {...stylex.props(styles.code)}>{item.code}</span>}
          </Flexbox>
        </Flexbox>
      ))}
    </Flexbox>
  );
});

ScopeList.displayName = 'ScopeList';

export default ScopeList;
