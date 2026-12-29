'use client';

import { ActionIcon, Popover } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { PlusIcon } from 'lucide-react';
import { type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';

import AccessSwitches from './AccessSwitches';
import type { SkillCardData } from './skillCards';
import type { Assistant } from './useAssistants';
import { canSwitchAgents, useSkillAccess } from './useSkillCenter';

const styles = stylex.create({
  content: {
    maxHeight: 'min(480px, 70vh)',
    overflowY: 'auto',
    width: 280,
  },
});

interface AccessMenuProps {
  assistants: Assistant[];
  card: SkillCardData;
  children?: ReactElement;
}

/** Decides who can use a skill without opening it. */
const AccessMenu = ({ assistants, card, children }: AccessMenuProps) => {
  const { t } = useTranslation('setting');
  const [open, setOpen] = useState(false);
  const access = useSkillAccess();

  return (
    <Popover
      open={open}
      placement={'bottomRight'}
      trigger={'click'}
      content={
        <div {...stylex.props(styles.content)}>
          <AccessSwitches
            agents={card.agents}
            assistantIds={card.assistantIds}
            assistants={assistants.filter(({ mine }) => mine)}
            disabled={!canSwitchAgents(card)}
            onAssistant={(id, on) => access.setAssistant(card, id, on)}
            onLocalAgent={(id, on) => access.setLocalAgent([card], id, on)}
          />
        </div>
      }
      onOpenChange={setOpen}
    >
      {children ?? (
        <ActionIcon
          active={open}
          icon={PlusIcon}
          size={'small'}
          title={t('skillCenter.access.pick')}
        />
      )}
    </Popover>
  );
};

AccessMenu.displayName = 'SkillAccessMenu';

export default AccessMenu;
