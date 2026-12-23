import { ArrowUpDown, CornerDownLeft } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { useCommandMenuContext } from '../CommandMenuContext';
import { styles } from '../styles';

/**
 * Show available keyboard actions for the Command Menu.
 */
const CommandFooter = memo(() => {
  const { t } = useTranslation('common');
  const { isCommandPrefix, page, search, selectedAgent } = useCommandMenuContext();
  const showFilterHints = !page && !selectedAgent && !search.trimStart().startsWith('@');

  return (
    <div className={styles.commandFooter}>
      <div className={styles.kbd}>
        <CornerDownLeft className={styles.kbdIcon} />
        <span>{t('cmdk.toOpen')}</span>
      </div>
      <div className={styles.kbd}>
        <ArrowUpDown className={styles.kbdIcon} />
        <span>{t('cmdk.toSelect')}</span>
      </div>
      {showFilterHints && !isCommandPrefix && (
        <div className={styles.kbd}>
          <span>{t('cmdk.keyboard.Tab')}</span>
          <span>{t('cmdk.toFilter')}</span>
        </div>
      )}
      {showFilterHints && search.trim().length > 0 && (
        <div className={styles.kbd}>
          <span>{t('cmdk.keyboard.ShiftEnter')}</span>
          <span>{t('cmdk.askAI')}</span>
        </div>
      )}
    </div>
  );
});

CommandFooter.displayName = 'CommandFooter';

export default CommandFooter;
