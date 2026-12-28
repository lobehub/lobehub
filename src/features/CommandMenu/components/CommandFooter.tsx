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
    <div className={styles.commandFooter}>
      {hasActionableItems && (
        <>
          <div className={styles.kbd}>
            <CornerDownLeft className={styles.kbdIcon} />
            <span>{t('cmdk.toOpen')}</span>
          </div>
          <div className={styles.kbd}>
            <ArrowUpDown className={styles.kbdIcon} />
            <span>{t('cmdk.toSelect')}</span>
          </div>
        </>
      )}
      {showFilterHints && !isCommandPrefix && (
        <div className={styles.kbd}>
          <span>{t('cmdk.keyboard.Tab')}</span>
          <span>{t('cmdk.toFilter')}</span>
        </div>
      )}
    </div>
  );
});

CommandFooter.displayName = 'CommandFooter';

export default CommandFooter;
