import { Button, Flexbox, Icon, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { Activity, Plus } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';

const styles = stylex.create({
  emptyCard: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingBlock: '64px',
    paddingInline: '24px',
    borderWidth: '1px',
    borderStyle: 'dashed',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: cssVar.borderRadiusLG,
    textAlign: 'center',
    backgroundColor: cssVar.colorFillQuaternary,
    backgroundImage: 'none',
  },
  iconBox: {
    display: 'flex',
    flexShrink: 0,
    alignItems: 'center',
    justifyContent: 'center',
    width: '56px',
    height: '56px',
    borderRadius: cssVar.borderRadiusLG,
    backgroundColor: cssVar.colorFillTertiary,
    backgroundImage: 'none',
  },
});

interface EmptyStateProps {
  /** The button text; a Lobe Bench benchmark starts an experiment rather than a run. */
  createLabel?: string;
  onCreate: () => void;
}

const EmptyState = memo<EmptyStateProps>(({ createLabel, onCreate }) => {
  const { t } = useTranslation('eval');

  return (
    <Flexbox className={stylex.props(styles.emptyCard).className} gap={16}>
      <div {...stylex.props(styles.iconBox)}>
        <Icon
          icon={Activity}
          size={ICON_DISPLAY_SIZE.xs}
          style={{ color: cssVar.colorTextTertiary }}
        />
      </div>
      <Flexbox align="center" gap={4}>
        <Text weight={600}>{t('run.empty.title')}</Text>
        <Text color={cssVar.colorTextTertiary} fontSize={12}>
          {t('run.empty.descriptionBenchmark')}
        </Text>
      </Flexbox>
      <Button icon={Plus} variant="primary" onClick={onCreate}>
        {createLabel ?? t('run.actions.create')}
      </Button>
    </Flexbox>
  );
});

export default EmptyState;
