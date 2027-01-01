'use client';

import { ActionIcon, Flexbox, Icon, Text } from '@lobehub/ui';
import { SkillsIcon } from '@lobehub/ui/icons';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { XIcon } from 'lucide-react';
import { createContext, type ReactNode, use } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import RightPanel from '@/features/RightPanel';
import { densityTokens } from '@/styles/density.stylex';
import { isMobileSurface } from '@/utils/mobileSurface';

/** The page has no room for two columns. */
export const NarrowPageContext = createContext(false);

const styles = stylex.create({
  cover: {
    backgroundColor: cssVar.colorBgContainer,
    inset: 0,
    position: 'absolute',
    zIndex: 10,
  },
  footer: {
    borderBlockStartColor: cssVar.colorBorderSecondary,
    borderBlockStartStyle: 'solid',
    borderBlockStartWidth: 1,
    flex: 'none',
    paddingBlock: 10,
    paddingInline: 16,
  },
  header: {
    borderBlockEndColor: cssVar.colorBorderSecondary,
    borderBlockEndStyle: 'solid',
    borderBlockEndWidth: 1,
    flex: 'none',
    // As high as the page's own title row beside it.
    height: `calc(${densityTokens['--lobe-density-header-height']} + 1px)`,
    paddingInlineEnd: 12,
    paddingInlineStart: 16,
  },
});

/** Beside the list it was opened from, so the next one is a click away; over it where both do not fit. */
export const SidePanel = ({
  children,
  onClose,
  open,
}: {
  children: ReactNode;
  onClose: () => void;
  open: boolean;
}) => {
  const narrow = use(NarrowPageContext);
  // A phone has its own full-screen panel.
  if (narrow && !isMobileSurface())
    return open && <div {...stylex.props(styles.cover)}>{children}</div>;
  return (
    <RightPanel
      expandFollowsSelection
      defaultWidth={520}
      expand={open}
      maxWidth={760}
      minWidth={360}
      onExpandChange={(expand) => {
        if (!expand) onClose();
      }}
    >
      {open && children}
    </RightPanel>
  );
};

SidePanel.displayName = 'SkillSidePanel';

interface PanelContentProps {
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  /** Stays in sight while the panel scrolls. */
  title?: string;
}

export const PanelContent = ({ actions, children, footer, onClose, title }: PanelContentProps) => {
  const { t } = useTranslation('common');
  return (
    <Flexbox height={'100%'} style={{ minHeight: 0 }}>
      <Flexbox horizontal align={'center'} gap={8} {...stylex.props(styles.header)}>
        <Flexbox horizontal align={'center'} flex={1} gap={8} style={{ minWidth: 0 }}>
          {title && (
            <>
              <Icon icon={SkillsIcon} size={ICON_SIZE.md} />
              <Text ellipsis weight={600}>
                {title}
              </Text>
            </>
          )}
        </Flexbox>
        {actions}
        <ActionIcon icon={XIcon} size={'small'} title={t('close')} onClick={onClose} />
      </Flexbox>
      <Flexbox flex={1} style={{ minHeight: 0, overflowY: 'auto' }}>
        {children}
      </Flexbox>
      {footer && (
        <Flexbox horizontal align={'center'} gap={12} {...stylex.props(styles.footer)}>
          {footer}
        </Flexbox>
      )}
    </Flexbox>
  );
};

PanelContent.displayName = 'SkillPanelContent';
