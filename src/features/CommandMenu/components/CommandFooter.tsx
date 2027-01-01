import * as stylex from '@stylexjs/stylex';
import { ArrowUpDown, CornerDownLeft } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useCommandMenuContext } from '../CommandMenuContext';
import { styles } from '../styles';

interface CommandFooterProps {
  hasActionableItems?: boolean;
}

/**
 * Show available keyboard actions for the Command Menu.
 */
const CommandFooter = memo<CommandFooterProps>(({ hasActionableItems = true }) => {
  const { t } = useTranslation('common');
  const { isCommandPrefix, page, search, selectedAgent } = useCommandMenuContext();
  const showFilterHints = !page && !selectedAgent && !search.trimStart().startsWith('@');

  return (
    <div {...stylex.props(styles.commandFooter)}>
      {hasActionableItems && (
        <>
          <div {...stylex.props(styles.kbd)}>
            <CornerDownLeft className={stylex.props(styles.kbdIcon).className} />
            <span>{t('cmdk.toOpen')}</span>
          </div>
          <div {...stylex.props(styles.kbd)}>
            <ArrowUpDown className={stylex.props(styles.kbdIcon).className} />
            <span>{t('cmdk.toSelect')}</span>
          </div>
        </>
      )}
      {showFilterHints && !isCommandPrefix && (
        <div {...stylex.props(styles.kbd)}>
          <span>{t('cmdk.keyboard.Tab')}</span>
          <span>{t('cmdk.toFilter')}</span>
        </div>
      )}
    </div>
  );
});

CommandFooter.displayName = 'CommandFooter';

export default CommandFooter;
