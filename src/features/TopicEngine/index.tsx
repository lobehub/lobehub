import type { AgentHarness } from '@lobechat/types';
import { Button, DropdownMenu, Flexbox, Text } from '@lobehub/ui';
import { ChevronDown } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { usePermission } from '@/hooks/usePermission';

import { useStopTopicRounds, useSwitchTopicEngine } from './useSwitchTopicEngine';
import { topicEngineNote, useTopicEngine } from './useTopicEngine';

const ENGINES = [
  { engine: 'go-v1', label: 'engine.new' },
  { engine: 'legacy', label: 'engine.previous' },
] as const satisfies { engine: AgentHarness; label: string }[];

interface TopicEngineSwitcherProps {
  agentId?: string;
  topicId?: string | null;
}

/** Says at the top of a topic which engine its next round uses, and switches it. */
const TopicEngineSwitcher = memo<TopicEngineSwitcherProps>(({ agentId, topicId }) => {
  const { t } = useTranslation('topic');
  const { allowed: canEdit } = usePermission('edit_own_content');
  const [open, setOpen] = useState(false);
  const engine = useTopicEngine({ agentId, isOpen: open, topicId });
  const switchEngine = useSwitchTopicEngine();
  const stop = useStopTopicRounds();
  if (!engine || !topicId) return null;

  const isNew = engine.engine === 'go-v1';
  const note = topicEngineNote(engine);
  const current = t(isNew ? 'engine.new' : 'engine.previous');

  return (
    <DropdownMenu
      open={open}
      placement={'bottomRight'}
      footer={
        note && (
          <Flexbox gap={8} padding={12} style={{ maxWidth: 280 }}>
            <Text fontSize={12} type={'secondary'}>
              {t(note.text)}
            </Text>
            {note.canStop && canEdit && (
              <Button
                size={'small'}
                onClick={() => {
                  setOpen(false);
                  void stop(topicId, engine.waitingFor);
                }}
              >
                {t('engine.stop')}
              </Button>
            )}
          </Flexbox>
        )
      }
      header={
        <Flexbox paddingBlock={8} paddingInline={12} style={{ maxWidth: 280 }}>
          <Text fontSize={12} type={'secondary'}>
            {t('engine.scope')}
          </Text>
        </Flexbox>
      }
      items={ENGINES.map(({ engine: option, label }) => ({
        checked: engine.choice === option,
        closeOnClick: true,
        disabled: !canEdit,
        key: option,
        label: t(label),
        onCheckedChange: () => {
          if (engine.choice !== option) void switchEngine(topicId, option);
        },
        type: 'checkbox' as const,
      }))}
      onOpenChange={setOpen}
    >
      <Button
        aria-label={t('engine.current', { name: current })}
        size={'small'}
        style={{ flexShrink: 0 }}
        type={'text'}
      >
        {current}
        <ChevronDown size={'1em'} />
      </Button>
    </DropdownMenu>
  );
});

TopicEngineSwitcher.displayName = 'TopicEngineSwitcher';

export default TopicEngineSwitcher;
