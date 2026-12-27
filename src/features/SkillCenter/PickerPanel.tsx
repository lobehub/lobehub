'use client';

import { Button, Center, Flexbox, SearchBar, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import SkillIcon from '@/features/Marketplace/Skills/SkillIcon';
import WorkspaceLink from '@/features/Workspace/WorkspaceLink';

import { PanelContent } from './SidePanel';
import { matchesSkill, type SkillCardData } from './skillCards';
import SkillName from './SkillName';
import { canSwitchAgents } from './useSkillCenter';

const styles = stylex.create({
  link: { color: cssVar.colorText, textDecorationLine: 'underline', textUnderlineOffset: 3 },
  search: {
    backgroundColor: cssVar.colorBgContainer,
    insetBlockStart: 0,
    paddingBlock: 12,
    position: 'sticky',
    zIndex: 1,
  },
});

interface PickerRowProps {
  added: boolean;
  card: SkillCardData;
  onAdd: () => Promise<unknown>;
  uploads: boolean;
}

const PickerRow = ({ added, card, onAdd, uploads }: PickerRowProps) => {
  const { t } = useTranslation('setting');
  const [adding, setAdding] = useState(false);
  // One waiting for a decision cannot be uploaded on the way.
  const settled = canSwitchAgents(card) && !(uploads && card.view.warning);

  const add = async () => {
    setAdding(true);
    try {
      await onAdd();
    } finally {
      setAdding(false);
    }
  };

  return (
    <Flexbox horizontal align={'center'} gap={10} style={{ minHeight: 56 }}>
      <SkillIcon size={ICON_DISPLAY_SIZE.sm} />
      <SkillName name={card.name} title={card.title} />
      {added ? (
        <Text fontSize={13} style={{ flex: 'none' }} type={'secondary'}>
          {t('skillCenter.picker.added')}
        </Text>
      ) : (
        <Button
          disabled={!settled}
          loading={adding}
          size={'small'}
          style={{ flex: 'none' }}
          title={settled ? undefined : t('skillCenter.picker.settleFirst')}
          variant={'secondary'}
          onClick={() => void add()}
        >
          {t(uploads ? 'skillCenter.picker.uploadAndAdd' : 'skillCenter.picker.add')}
        </Button>
      )}
    </Flexbox>
  );
};

interface PickerPanelProps {
  cards: SkillCardData[];
  has: (card: SkillCardData) => boolean;
  installPath: string;
  name: string;
  /** An assistant reads the library, so a skill that is only here has to go there first. */
  needsUpload: boolean;
  onAdd: (card: SkillCardData) => Promise<unknown>;
  onClose: () => void;
}

/** Gives one agent skills from the library. */
const PickerPanel = ({
  cards,
  has,
  installPath,
  name,
  needsUpload,
  onAdd,
  onClose,
}: PickerPanelProps) => {
  const { t } = useTranslation('setting');
  const [keyword, setKeyword] = useState('');
  const shown = cards.filter((card) => matchesSkill(card, keyword));

  return (
    <PanelContent
      title={t('skillCenter.picker.title', { name })}
      footer={
        <Flexbox horizontal gap={12}>
          <Text type={'secondary'}>{t('skillCenter.picker.missing')}</Text>
          <WorkspaceLink to={installPath} {...stylex.props(styles.link)}>
            {t('skillCenter.picker.install')}
          </WorkspaceLink>
        </Flexbox>
      }
      onClose={onClose}
    >
      <Flexbox paddingInline={16}>
        <div {...stylex.props(styles.search)}>
          <SearchBar
            allowClear
            placeholder={t('skillCenter.picker.search')}
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
          />
        </div>
        {shown.map((card) => (
          <PickerRow
            added={has(card)}
            card={card}
            key={card.key}
            uploads={needsUpload && !card.item}
            onAdd={() => onAdd(card)}
          />
        ))}
        {shown.length === 0 && (
          <Center paddingBlock={48}>
            <Text type={'secondary'}>{t('skillSync.pending.noMatch')}</Text>
          </Center>
        )}
      </Flexbox>
    </PanelContent>
  );
};

PickerPanel.displayName = 'SkillPickerPanel';

export default PickerPanel;
