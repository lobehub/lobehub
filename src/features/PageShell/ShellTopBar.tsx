'use client';

import { createStaticStyles, cssVar, Flexbox, Icon, Text } from '@lobehub/ui';
import { ArrowLeft, ChevronsUpDownIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { useActiveWorkspace } from '@/business/client/hooks/useActiveWorkspace';
import { useWorkspaces } from '@/business/client/hooks/useWorkspaces';
import { ProductLogo } from '@/components/Branding';
import WorkspaceAvatar from '@/components/WorkspaceAvatar';
import { ICON_SIZE } from '@/const/iconSize';
import UserAvatar from '@/features/User/UserAvatar';
import { densityVars } from '@/styles/densityVars';

/**
 * The application bar for pages that live OUTSIDE the main left-nav shell.
 *
 * The product's primary chrome is a vertical rail, which suits surfaces you
 * browse. A page someone was linked to needs the opposite: name the product
 * and the collection along the top edge, then get out of the way. Routes like
 * `/acceptance` are registered outside `(main)`, so without this bar they
 * begin at the very top of the window with no chrome at all — which is what
 * makes a standalone, shareable page read as an inner pane of a console.
 *
 * The bar owns no data beyond the workspace scope; the collection supplies its
 * own title, its menu, and where "back" goes.
 */
interface ShellTopBarProps {
  /** Trailing controls placed before the user avatar. */
  actions?: ReactNode;
  /**
   * Brand click target. The brand mark doubles as the way out: hovering swaps
   * it for a back arrow rather than spending a second slot on a control that
   * is only occasionally wanted.
   */
  onBack?: () => void;
  /**
   * Replaces the read-only workspace pill, e.g. with a control that switches
   * the page's scope. Rendered in personal scope too.
   */
  scope?: ReactNode;
  /** The collection this page belongs to, e.g. Deliveries. */
  title?: ReactNode;
  /** Sits right after the title — typically the button opening the list drawer. */
  titleExtra?: ReactNode;
}

const styles = createStaticStyles(({ css }) => ({
  back: css`
    position: absolute;
    inset: 0;

    display: grid;
    place-items: center;

    opacity: 0;
  `,
  brand: css`
    position: relative;
    inline-size: 26px;
    block-size: 26px;
    border-radius: ${cssVar.borderRadius};
  `,
  brandInteractive: css`
    cursor: pointer;

    &:hover .shell-brand-mark {
      opacity: 0;
    }

    &:hover .shell-brand-back {
      opacity: 1;
    }
  `,
  mark: css`
    position: absolute;
    inset: 0;

    display: grid;
    place-items: center;

    opacity: 1;
  `,
  root: css`
    flex: none;

    block-size: 48px;
    padding-inline: ${densityVars.contentGap};
    border-block-end: 1px solid ${cssVar.colorBorderSecondary};

    background: ${cssVar.colorBgLayout};
  `,
  scopePill: css`
    cursor: default;
    padding-block: 3px;
    padding-inline: 6px;
    border-radius: ${cssVar.borderRadius};
    font-size: 13px;
  `,
}));

const ShellTopBar = ({ actions, onBack, scope, title, titleExtra }: ShellTopBarProps) => {
  const workspace = useActiveWorkspace();
  const workspaces = useWorkspaces();

  // The pill is a SCOPE SWITCHER, not an identity label. Personal scope has no
  // scope to switch to, so the bar is the product, the collection, and you.
  const switchable = workspaces.length > 1;
  const scopeName = workspace?.name;

  return (
    <Flexbox horizontal align={'center'} className={styles.root} gap={8}>
      <div
        className={onBack ? `${styles.brand} ${styles.brandInteractive}` : styles.brand}
        onClick={onBack}
      >
        <div className={`shell-brand-mark ${styles.mark}`}>
          <ProductLogo size={ICON_SIZE.xl} />
        </div>
        {onBack && (
          <div className={`shell-brand-back ${styles.back}`}>
            <Icon icon={ArrowLeft} size={ICON_SIZE.md} />
          </div>
        )}
      </div>

      {title && (
        <Text ellipsis fontSize={15} style={{ minWidth: 0 }} weight={600}>
          {title}
        </Text>
      )}
      {titleExtra}

      {scope ??
        (scopeName && (
          <Flexbox horizontal align={'center'} className={styles.scopePill} gap={6}>
            <WorkspaceAvatar avatar={workspace?.avatar} name={scopeName} size={20} />
            <Text fontSize={13} weight={600}>
              {scopeName}
            </Text>
            {switchable && <ChevronsUpDownIcon color={cssVar.colorTextQuaternary} size="1em" />}
          </Flexbox>
        ))}

      <Flexbox flex={1} />
      {actions}
      <UserAvatar clickable size={26} />
    </Flexbox>
  );
};

export default ShellTopBar;
