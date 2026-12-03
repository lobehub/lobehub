import { Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Settings } from 'lucide-react';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import urlJoin from 'url-join';

import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';

import { FOOTER_HEIGHT } from '../const';

const styles = stylex.create({
  action: {
    cursor: 'pointer',

    display: 'flex',
    gap: 8,
    alignItems: 'center',

    width: '100%',
    height: 32,
    paddingBlock: 0,
    paddingInline: 8,
    borderWidth: 0,
    borderStyle: 'none',
    borderRadius: cssVar.borderRadius,

    fontFamily: 'inherit',
    fontSize: 'inherit',
    lineHeight: 'inherit',
    color: { default: cssVar.colorTextSecondary, ':hover': cssVar.colorText },

    backgroundColor: { default: 'transparent', ':hover': cssVar.colorFillTertiary },
    outlineStyle: { default: 'none', ':focus-visible': 'solid' },
    outlineWidth: 2,
    outlineOffset: -2,
    outlineColor: cssVar.colorPrimaryBorder,
  },
  root: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',

    paddingInline: 8,

    borderBlockStartWidth: 1,
    borderBlockStartStyle: 'solid',
    borderBlockStartColor: cssVar.colorBorderSecondary,
  },
});

interface FooterProps {
  /** Called before navigating, so the panel closes instead of staying open behind the page. */
  onNavigate?: () => void;
  /** Provider currently browsed in the rail; its settings page is the one that opens. */
  provider?: string;
}

/**
 * Bottom row of the model switch panel: the one place to leave the picker for the settings page
 * that owns the list (enable providers, add a key, switch a model off).
 */
export const Footer: FC<FooterProps> = ({ provider, onNavigate }) => {
  const { t } = useTranslation('components');
  const navigate = useWorkspaceAwareNavigate();

  return (
    // The StyleX babel pass only resolves theme modules inside `stylex.create`, so `FOOTER_HEIGHT`
    // stays out of the style object and the height rides on the element instead.
    <div className={stylex.props(styles.root).className} style={{ height: FOOTER_HEIGHT }}>
      <button
        type={'button'}
        {...stylex.props(styles.action)}
        onClick={() => {
          onNavigate?.();
          navigate(urlJoin('/settings/provider', provider || 'all'));
        }}
      >
        <Icon icon={Settings} size={16} />
        <span>{t('ModelSwitchPanel.footer.settings')}</span>
      </button>
    </div>
  );
};
