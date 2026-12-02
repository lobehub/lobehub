import { Button, createModal, Empty, Flexbox, SearchBar, Text, useModalContext } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { t } from 'i18next';
import { SearchXIcon, UsersIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { MemberOption, memberPickerStyles } from './AddMemberModal';
import type { MemberCandidate } from './memberSearch';
import { filterMemberCandidates } from './memberSearch';

interface TransferProjectContentProps {
  candidates: MemberCandidate[];
  /** The previous creator loses sight of a private project once it is handed over. */
  isPrivate?: boolean;
  /** Resolves once the project has a new creator; rejects to keep the dialog open. */
  onTransfer: (userId: string) => Promise<void>;
}

/** Pick the one active workspace member who takes the project over. */
function TransferProjectContent({
  candidates,
  isPrivate,
  onTransfer,
}: TransferProjectContentProps) {
  const { t } = useTranslation('project');
  const { close } = useModalContext();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string>();
  const [saving, setSaving] = useState(false);
  const filtered = filterMemberCandidates(candidates, query);

  const submit = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      await onTransfer(selected);
      close();
    } catch {
      // The caller reports the failure; keep the choice so it can be retried.
    } finally {
      setSaving(false);
    }
  };

  return (
    <Flexbox>
      <Flexbox gap={12} {...stylex.props(memberPickerStyles.header)}>
        <Text type="secondary">
          {t(isPrivate ? 'review.transfer.privateDescription' : 'review.transfer.description')}
        </Text>
        <SearchBar
          autoFocus
          placeholder={t('review.members.search')}
          value={query}
          variant="filled"
          onChange={(event) => setQuery(event.target.value)}
        />
      </Flexbox>
      <Flexbox
        aria-disabled={saving}
        aria-label={t('review.transfer.title')}
        inert={saving}
        role="listbox"
        {...stylex.props(memberPickerStyles.list)}
      >
        {filtered.length ? (
          filtered.map((member) => (
            <MemberOption
              key={member.userId}
              member={member}
              selected={selected === member.userId}
              onToggle={() => setSelected(member.userId)}
            />
          ))
        ) : (
          <Empty
            description={t(candidates.length ? 'review.members.noMatch' : 'review.transfer.empty')}
            icon={candidates.length ? SearchXIcon : UsersIcon}
            style={{ paddingBlock: 48 }}
          />
        )}
      </Flexbox>
      <Flexbox
        horizontal
        align="center"
        gap={8}
        justify="flex-end"
        {...stylex.props(memberPickerStyles.footer)}
      >
        <Button disabled={saving} onClick={close}>
          {t('cancel', { ns: 'common' })}
        </Button>
        <Button
          disabled={!selected}
          loading={saving}
          variant="primary"
          onClick={() => void submit()}
        >
          {t('review.transfer.confirm')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
}

export const openTransferProjectModal = (props: TransferProjectContentProps) =>
  createModal({
    content: <TransferProjectContent {...props} />,
    footer: null,
    styles: { content: { overflow: 'hidden', padding: 0 } },
    title: t('review.transfer.title', { ns: 'project' }),
    width: 'min(90vw, 520px)',
  });
