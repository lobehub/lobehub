import { ActionIcon } from '@lobehub/ui';
import { MessageCirclePlusIcon, MousePointer2Icon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { artboardActions, useArtboardStore } from '../store';

const TOOL_SIZE = { blockSize: 30, borderRadius: 8, size: 18, strokeWidth: 1.75 };

const TOOLS = [
  { icon: MousePointer2Icon, label: 'artboard.tool.select', tool: 'select' },
  { icon: MessageCirclePlusIcon, label: 'artboard.tool.comment', tool: 'comment' },
] as const;

const ToolSwitch = () => {
  const { t } = useTranslation('project');
  const current = useArtboardStore((s) => s.tool);

  return TOOLS.map(({ icon, label, tool }) => (
    <ActionIcon
      active={current === tool}
      aria-label={t(label)}
      aria-pressed={current === tool}
      icon={icon}
      key={tool}
      size={TOOL_SIZE}
      title={t(label)}
      onClick={() => artboardActions.setTool(tool)}
    />
  ));
};

export default ToolSwitch;
