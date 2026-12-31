'use client';

import {
  Breadcrumb,
  type BreadcrumbItem,
  // oxlint-disable-next-line stylex-migration/no-emotion-styles -- Breadcrumb renders its links without a slot
  createStaticStyles,
  Flexbox,
  Icon,
  Text,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ChevronRightIcon, HomeIcon } from 'lucide-react';
import type { MouseEvent, ReactNode } from 'react';
import { memo } from 'react';
import { flushSync } from 'react-dom';

import { getContainerTopInset } from '@/features/DesktopLayoutContainer/cssVariables';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { useDensityTokens, useHeaderActionSize } from '@/styles/density';
import { isModifierClick } from '@/utils/navigation';

import BackButton from './components/BackButton';
import { SIDEBAR_HEADER_PADDING_INLINE } from './constants';
import { useNavItemMetrics } from './density';
import ToggleLeftPanelButton from './ToggleLeftPanelButton';

const styles = stylex.create({
  breadcrumbItem: {
    fontSize: '12px',
    fontWeight: 'normal',
    color: cssVar.colorTextDescription,
  },
  container: {
    overflow: 'hidden',
  },
});

const breadcrumbClassNames = { item: stylex.props(styles.breadcrumbItem).className };

const fallback = createStaticStyles(({ css, cssVar }) => ({
  breadcrumb: css`
    a:hover {
      color: ${cssVar.colorText};
    }
  `,
}));

interface SideBarHeaderLayoutProps {
  /** `backTo` is a literal path that already carries its workspace scope. */
  backEscape?: boolean;
  backTo?: string;
  breadcrumb?: BreadcrumbItem[];
  /** Override the leading home breadcrumb item (defaults to home icon → `/`). */
  homeItem?: BreadcrumbItem;
  left?: ReactNode;
  /** Runs before the back navigation; `preventDefault()` cancels it. */
  onBack?: (event: MouseEvent) => void;
  right?: ReactNode;
  showBack?: boolean;
  showTogglePanelButton?: boolean;
}

const SideBarHeaderLayout = memo<SideBarHeaderLayoutProps>(
  ({
    left,
    right,
    backTo = '/',
    backEscape,
    onBack,
    showBack = true,
    breadcrumb = [],
    homeItem,
    showTogglePanelButton = true,
  }) => {
    const navigate = useWorkspaceAwareNavigate();
    const { headerTitleFontSize, headerTitleWeight } = useNavItemMetrics();
    const { headerHeight } = useDensityTokens();
    const topInset = getContainerTopInset();
    const headerActionSize = useHeaderActionSize(true);
    const leftContent = left ? (
      <Flexbox
        horizontal
        align={'center'}
        flex={1}
        gap={2}
        style={{
          overflow: 'hidden',
        }}
      >
        {showBack && (
          <BackButton escape={backEscape} size={headerActionSize} to={backTo} onClick={onBack} />
        )}
        {left && typeof left === 'string' ? (
          <Text ellipsis fontSize={headerTitleFontSize} weight={headerTitleWeight}>
            {left}
          </Text>
        ) : (
          left
        )}
      </Flexbox>
    ) : (
      <Flexbox flex={1} paddingInline={6}>
        <Breadcrumb
          className={fallback.breadcrumb}
          classNames={breadcrumbClassNames}
          separator={<Icon icon={ChevronRightIcon} />}
          items={[
            homeItem ?? {
              href: '/',
              title: <Icon icon={HomeIcon} />,
            },
            ...breadcrumb,
          ].map((item) => ({
            ...item,
            onClick: (event) => {
              if (isModifierClick(event)) return;
              const href = item.href;
              if (href) {
                event.preventDefault();
                event.stopPropagation();
                // eslint-disable-next-line @eslint-react/dom-no-flush-sync
                flushSync(() => navigate(href));
              }
            },
          }))}
        />
      </Flexbox>
    );

    return (
      <Flexbox
        horizontal
        align={'center'}
        className={stylex.props(styles.container).className}
        flex={'none'}
        height={headerHeight + topInset}
        justify={'space-between'}
        paddingInline={SIDEBAR_HEADER_PADDING_INLINE}
        style={{ paddingBlockStart: topInset }}
      >
        {leftContent}
        <Flexbox horizontal align={'center'} flex={'none'} gap={2} justify={'flex-end'}>
          {showTogglePanelButton && <ToggleLeftPanelButton drawerOnly />}
          {right}
        </Flexbox>
      </Flexbox>
    );
  },
);

export default SideBarHeaderLayout;
