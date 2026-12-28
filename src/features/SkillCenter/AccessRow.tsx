'use client';

import { Button, Flexbox, Text } from '@lobehub/ui';
import { useTranslation } from 'react-i18next';

import AccessMenu from './AccessMenu';
import AgentIcons from './AgentIcons';
import type { SkillCardData } from './skillCards';
import type { Assistant } from './useAssistants';

const MAX_ASSISTANTS = 6;

interface AccessRowProps {
  assistants: Assistant[];
  canEdit: boolean;
  card: SkillCardData;
}

/** Who can use a skill, in one line: the switches open from it, so a long list never pushes the skill away. */
const AccessRow = ({ assistants, canEdit, card }: AccessRowProps) => {
  const { t } = useTranslation('setting');
  const used =
    card.agents.some(({ on }) => on) || assistants.some(({ id }) => card.assistantIds.includes(id));
  if (card.agents.length === 0 && !assistants.some(({ mine }) => mine)) return null;

  return (
    <Flexbox horizontal align={'center'} gap={12}>
      <Text fontSize={13} style={{ flex: 'none' }} type={'secondary'}>
        {t('skillCenter.access.title')}
      </Text>
      <Flexbox horizontal align={'center'} flex={1} style={{ minWidth: 0 }}>
        {used ? (
          <AgentIcons
            agents={card.agents}
            assistantIds={card.assistantIds}
            assistants={assistants}
            max={MAX_ASSISTANTS}
          />
        ) : (
          <Text ellipsis fontSize={13}>
            {t('skillCenter.access.nobody')}
          </Text>
        )}
      </Flexbox>
      {canEdit && (
        <AccessMenu assistants={assistants} card={card}>
          <Button size={'small'} variant={'secondary'}>
            {t('skillCenter.access.choose')}
          </Button>
        </AccessMenu>
      )}
    </Flexbox>
  );
};

AccessRow.displayName = 'SkillAccessRow';

export default AccessRow;
