'use client';

import { Block, Center, cssVar, Flexbox, Icon, Text, Tooltip } from '@lobehub/ui';
import { cssVar as sxVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { CircleCheck } from 'lucide-react';
import { createContext, memo, type ReactNode, use } from 'react';

import { ICON_SIZE } from '@/const/iconSize';
import NavItem, { type NavItemProps } from '@/features/NavPanel/components/NavItem';
import { useInterfaceDensity } from '@/styles/density';
import { densityTokens } from '@/styles/density.stylex';
import { densityVars } from '@/styles/densityVars';

/**
 * `nav` is the compact sidebar row beside a detail pane; `page` is the
 * full-width management list, and `catalog` is the Marketplace discovery list.
 */
type SkillListVariant = 'nav' | 'page' | 'catalog';

const SkillListVariantContext = createContext<SkillListVariant>('nav');

export const SkillListVariantProvider = SkillListVariantContext.Provider;

export const useSkillListVariant = () => (use(SkillListVariantContext) === 'nav' ? 'nav' : 'page');

const styles = stylex.create({
  // A borderless row in a two-column catalog (the Codex Plugins row): a 36px
  // tile with a hairline border and the base radius identifies an entry,
  // whitespace separates entries, the trailing slot is its one action (`+` or `⋯`).
  iconTile: {
    backgroundColor: sxVar.colorBgContainer,
    borderColor: sxVar.colorBorderSecondary,
    borderRadius: sxVar.borderRadius,
    borderStyle: 'solid',
    borderWidth: 1,
    flex: 'none',
    height: 36,
    overflow: 'hidden',
    width: 36,
  },
  // Compact page row: 6px padding around a 32px tile and a 20 + 2 + 18px text stack → 52px.
  iconTileCompact: {
    height: 32,
    width: 32,
  },
  iconTileCatalog: {
    height: densityTokens['--lobe-density-list-icon-size'],
    width: densityTokens['--lobe-density-list-icon-size'],
  },
  row: {
    minHeight: 64,
    minWidth: 0,
  },
  rowCompact: {
    minHeight: 48,
  },
  rowCatalog: {
    minHeight: `calc(${densityTokens['--lobe-density-list-icon-size']} + 20px)`,
  },
  trailing: {
    alignItems: 'center',
    display: 'flex',
    flex: 'none',
    gap: 8,
  },
});

interface SkillListRowProps {
  active?: boolean;
  agentType?: 'agent' | 'agent-group';
  /** Feedback line (connect error, ask an admin); shown in both variants. */
  description?: ReactNode;
  extra?: ReactNode;
  icon: NonNullable<NavItemProps['icon']>;
  onClick?: () => void;
  /** What the connector does; only the page row has room for it. */
  summary?: ReactNode;
  /** `data-testid` of the page row (the catalog rows keep the e2e hooks of the old cards). */
  testId?: string;
  title: string;
  titleColor?: string;
}

export type CatalogConnectRow = Pick<SkillListRowProps, 'icon' | 'onClick' | 'summary' | 'title'>;

const SkillListRow = memo<SkillListRowProps>(
  ({
    active,
    agentType,
    description,
    extra,
    icon,
    onClick,
    summary,
    testId,
    title,
    titleColor,
  }) => {
    const variant = use(SkillListVariantContext);
    const isCatalog = variant === 'catalog';
    const compact = useInterfaceDensity() === 'compact';

    if (variant === 'nav')
      return (
        <NavItem
          active={active}
          description={description}
          extra={extra}
          icon={icon}
          title={title}
          titleColor={titleColor}
          onClick={onClick}
        />
      );

    const IconNode = icon as () => ReactNode;

    return (
      <Block
        horizontal
        align={'center'}
        {...stylex.props(styles.row, compact && styles.rowCompact, isCatalog && styles.rowCatalog)}
        clickable={!!onClick}
        data-agent-type={agentType}
        data-testid={testId}
        gap={12}
        paddingBlock={densityVars.spaceSm}
        paddingInline={isCatalog ? 8 : 12}
        variant={'borderless'}
        onClick={onClick}
      >
        <Center
          {...stylex.props(
            styles.iconTile,
            compact && styles.iconTileCompact,
            isCatalog && styles.iconTileCatalog,
          )}
        >
          <IconNode />
        </Center>
        <Flexbox flex={1} gap={2} style={{ minWidth: 0 }}>
          <Text
            ellipsis
            fontSize={compact ? 13 : undefined}
            lineHeight={compact ? '20px' : undefined}
            weight={500}
          >
            {title}
          </Text>
          {summary && (
            <Text
              ellipsis
              color={cssVar.colorTextSecondary}
              fontSize={compact ? 12 : cssVar.fontSize}
              lineHeight={compact ? '18px' : undefined}
            >
              {summary}
            </Text>
          )}
          {description}
        </Flexbox>
        {/* Row actions stop their own clicks, so they never open the detail. */}
        {extra && <div {...stylex.props(styles.trailing)}>{extra}</div>}
      </Block>
    );
  },
);

SkillListRow.displayName = 'SkillListRow';

/** Connection indicator for the compact sidebar row. */
export const ConnectedStatus = memo<{ label: string }>(({ label }) => (
  <Tooltip title={label}>
    <Center width={20}>
      <Icon icon={CircleCheck} size={ICON_SIZE.md} style={{ color: cssVar.colorSuccess }} />
    </Center>
  </Tooltip>
));

ConnectedStatus.displayName = 'ConnectedStatus';

export default SkillListRow;
