'use client';

import { ActionIcon, Flexbox, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { XIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import RightPanel from '@/features/RightPanel';
import { densityTokens } from '@/styles/density.stylex';

const styles = stylex.create({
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

/** Beside the list it was opened from, so the next one is a click away. */
export const SidePanel = ({
  children,
  onClose,
  open,
}: {
  children: ReactNode;
  onClose: () => void;
  open: boolean;
}) => (
  <RightPanel
    expandFollowsSelection
    defaultWidth={440}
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

SidePanel.displayName = 'SkillSidePanel';

interface PanelContentProps {
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  title?: string;
}

export const PanelContent = ({ actions, children, footer, onClose, title }: PanelContentProps) => {
  const { t } = useTranslation('common');
  return (
    <Flexbox height={'100%'} style={{ minHeight: 0 }}>
      <Flexbox horizontal align={'center'} gap={8} {...stylex.props(styles.header)}>
        <Text ellipsis style={{ flex: 1, minWidth: 0 }} weight={600}>
          {title}
        </Text>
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
