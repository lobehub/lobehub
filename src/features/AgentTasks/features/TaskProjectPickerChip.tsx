import { Block } from '@lobehub/ui';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import ProjectSelector from './ProjectSelector';
import { useTaskChipMetrics } from './taskDensity';
import TaskProjectValue from './TaskProjectValue';

interface TaskProjectPickerChipProps {
  onChange: (projectId: string | null) => void;
  value: string | null;
}

const CHIP_TEXT_STYLE = { maxWidth: 160 };

/** The task composers' project chip. */
const TaskProjectPickerChip = memo<TaskProjectPickerChipProps>(({ onChange, value }) => {
  const { t } = useTranslation('chat');
  const taskChip = useTaskChipMetrics();

  return (
    <ProjectSelector value={value} onChange={onChange}>
      <Block clickable horizontal align="center" {...taskChip.chip} variant={'borderless'}>
        <TaskProjectValue
          emptyLabel={t('taskProject.label')}
          fontSize={12}
          iconSize={14}
          projectId={value}
          textStyle={CHIP_TEXT_STYLE}
        />
      </Block>
    </ProjectSelector>
  );
});

TaskProjectPickerChip.displayName = 'TaskProjectPickerChip';

export default TaskProjectPickerChip;
