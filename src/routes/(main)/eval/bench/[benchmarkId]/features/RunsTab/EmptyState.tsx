import { Button, createStaticStyles, cssVar, Flexbox, Icon, Text } from '@lobehub/ui';
import { Activity, Plus } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';

const styles = createStaticStyles(({ css }) => ({
  emptyCard: css`
    align-items: center;
    justify-content: center;

    padding-block: 64px;
    padding-inline: 24px;
    border: 1px dashed ${cssVar.colorBorderSecondary};
    border-radius: ${cssVar.borderRadiusLG};

    text-align: center;

    background: ${cssVar.colorFillQuaternary};
  `,
  iconBox: css`
    display: flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;

    width: 56px;
    height: 56px;
    border-radius: ${cssVar.borderRadiusLG};

    background: ${cssVar.colorFillTertiary};
  `,
}));

interface EmptyStateProps {
  /** The button text; a Lobe Bench benchmark starts an experiment rather than a run. */
  createLabel?: string;
  onCreate: () => void;
}

const EmptyState = memo<EmptyStateProps>(({ createLabel, onCreate }) => {
  const { t } = useTranslation('eval');

  return (
    <Flexbox className={styles.emptyCard} gap={16}>
      <div className={styles.iconBox}>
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
