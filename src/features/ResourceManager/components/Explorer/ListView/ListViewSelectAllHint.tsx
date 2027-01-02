import { Button, Flexbox } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { useTranslation } from 'react-i18next';

import type { SelectAllState } from '@/features/ResourceManager/store/initialState';

import { getListViewMinWidth } from './ListItem/constants';
import { styles } from './styles';

interface ListViewSelectAllHintProps {
  dataLength: number;
  isWorkspace?: boolean;
  onSelectAllResources: () => Promise<void>;
  selectAllState: SelectAllState;
  selectedCount: number;
  showSelectAllHint: boolean;
  total?: number;
}

const ListViewSelectAllHint = ({
  dataLength,
  onSelectAllResources,
  selectedCount,
  selectAllState,
  isWorkspace = false,
  showSelectAllHint,
  total,
}: ListViewSelectAllHintProps) => {
  const { t } = useTranslation('components');
  const isAllResultsSelected = selectAllState === 'all' && total === selectedCount;

  if (!showSelectAllHint) return null;

  return (
    <Flexbox
      horizontal
      align={'center'}
      className={stylex.props(styles.selectAllHint).className}
      gap={6}
      style={{ minWidth: getListViewMinWidth(isWorkspace) }}
      wrap={'wrap'}
    >
      <span>
        {t(
          selectAllState === 'all'
            ? total
              ? isAllResultsSelected
                ? 'FileManager.total.allSelectedCount'
                : 'FileManager.total.selectedCount'
              : 'FileManager.total.allSelectedFallback'
            : 'FileManager.total.loadedSelectedCount',
          {
            count: selectedCount,
          },
        )}
      </span>
      {selectAllState !== 'all' && (
        <Button size={'small'} variant={'link'} onClick={onSelectAllResources}>
          {total && total > dataLength
            ? t('FileManager.total.selectAll', {
                count: total,
              })
            : t('FileManager.total.selectAllFallback')}
        </Button>
      )}
    </Flexbox>
  );
};

export default ListViewSelectAllHint;
