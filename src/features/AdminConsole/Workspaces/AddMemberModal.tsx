'use client';

import { MAX_RESOURCE_COLLABORATORS_PER_ADD } from '@lobechat/const';
import type { AdminWorkspaceMemberCandidate } from '@lobechat/types';
import {
  Button,
  Center,
  Empty,
  Flexbox,
  Icon,
  SearchBar,
  Select,
  SkeletonAvatar,
  SkeletonText,
  Tag,
  Text,
  toast,
  useModalContext,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { useDebounce } from 'ahooks';
import { CheckIcon, SearchXIcon, UsersIcon } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import UserAvatar from '@/components/UserAvatar';
import { useAdminWorkspaceMemberCandidates } from '@/features/AdminConsole/hooks/useAdminWorkspaces';
import { adminConsoleService } from '@/services/adminConsole';

import { getWorkspaceErrorText } from './errorText';
import { styles } from './style';
import { personDisplayName, personSecondaryText, selectionNames } from './utils';

/** How long typing settles before a keystroke becomes a candidate request. */
export const CANDIDATE_SEARCH_DEBOUNCE_MS = 300;

export type AddMemberRole = 'admin' | 'member';

const CandidateRow = memo<{
  candidate: AdminWorkspaceMemberCandidate;
  onToggle: (userId: string) => void;
  selected: boolean;
}>(({ candidate, onToggle, selected }) => {
  const name = personDisplayName(candidate);
  const secondary = personSecondaryText(candidate, name);

  return (
    <div
      {...stylex.props(styles.pickerRow, selected && styles.pickerRowSelected)}
      aria-selected={selected}
      role={'option'}
      tabIndex={0}
      onClick={() => onToggle(candidate.userId)}
      onKeyDown={(event) => {
        // Focus reaches this row by tabbing out of the search field. Enter and
        // Space are what a listbox option answers to; Space needs the
        // preventDefault or it scrolls the list instead.
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        onToggle(candidate.userId);
      }}
    >
      <UserAvatar avatar={candidate.avatar} name={name} size={36} />
      <div {...stylex.props(styles.pickerRowText)}>
        <Text ellipsis weight={500}>
          {name}
        </Text>
        {secondary ? (
          <Text ellipsis fontSize={12} type={'secondary'}>
            {secondary}
          </Text>
        ) : null}
      </div>
      {selected ? (
        <span {...stylex.props(styles.pickerRowIndicator)}>
          <Icon icon={CheckIcon} size={'small'} />
        </span>
      ) : null}
    </div>
  );
});

CandidateRow.displayName = 'AdminAddMemberCandidateRow';

interface AddMemberModalProps {
  /** Called after a successful add so the drawer's member list refetches. */
  onAdded: () => Promise<unknown> | void;
  workspaceId: string;
}

/**
 * Add people to a workspace.
 *
 * Replaces the old single-field "email or username" form: that one required the
 * exact account an admin was looking for and accepted one person per confirm.
 * Here the list is browsable before anything is typed, fuzzy once it is, and a
 * selection is confirmed as one batch.
 */
const AddMemberModal = memo<AddMemberModalProps>(({ workspaceId, onAdded }) => {
  const { t } = useTranslation('adminConsole');
  const { close } = useModalContext();

  const [query, setQuery] = useState('');
  const [role, setRole] = useState<AddMemberRole>('member');
  const [selected, setSelected] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const debouncedQuery = useDebounce(query, { wait: CANDIDATE_SEARCH_DEBOUNCE_MS });
  const { data, isLoading } = useAdminWorkspaceMemberCandidates(workspaceId, {
    q: debouncedQuery,
  });

  const candidates = useMemo(() => data ?? [], [data]);

  /**
   * Names for the summary. A picked person can scroll out of the current
   * result, so the label comes from whoever we last saw rather than from the
   * filtered list alone.
   */
  const picked = useMemo(() => selectionNames(selected, candidates), [candidates, selected]);

  const toggle = (userId: string) => {
    setSelected((previous) => {
      if (previous.includes(userId)) return previous.filter((id) => id !== userId);
      if (previous.length >= MAX_RESOURCE_COLLABORATORS_PER_ADD) {
        // Same number the procedure refuses, so the cap is stated before the
        // admin builds a selection that cannot be submitted.
        toast.warning(
          t('workspaces.addModal.selectionLimit', { count: MAX_RESOURCE_COLLABORATORS_PER_ADD }),
        );
        return previous;
      }
      return [...previous, userId];
    });
  };

  const isInitialLoading = isLoading && candidates.length === 0;
  // A zero-result search must read as "no match", not as the first-run "nobody
  // to add" state: they call for different user reactions.
  const isSearchMiss = candidates.length === 0 && debouncedQuery.trim().length > 0;

  const handleConfirm = async () => {
    if (selected.length === 0) return;
    setSubmitting(true);
    try {
      await adminConsoleService.addWorkspaceMembers({ role, userIds: selected, workspaceId });
      toast.success(t('workspaces.addModal.added', { count: selected.length }));
      await onAdded();
      close();
    } catch (error) {
      // Everything the procedure can refuse (already a member, unknown account,
      // duplicate race) maps to a sentence; an unmapped failure never prints a
      // raw code.
      toast.error(getWorkspaceErrorText(error, t));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Flexbox>
      <div {...stylex.props(styles.header)}>
        <SearchBar
          autoFocus
          placeholder={t('workspaces.addModal.search')}
          value={query}
          variant={'filled'}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      <div
        aria-multiselectable
        aria-label={t('workspaces.addModal.title')}
        role={'listbox'}
        style={{ minHeight: 240 }}
      >
        <div {...stylex.props(styles.pickerList)}>
          {isInitialLoading ? (
            [0, 1, 2].map((key) => (
              <Center
                horizontal
                gap={12}
                justify={'flex-start'}
                key={key}
                style={{ paddingBlock: 10, paddingInline: 12 }}
              >
                <SkeletonAvatar size={36} />
                <SkeletonText style={{ marginBottom: 0, width: 180 }} />
              </Center>
            ))
          ) : candidates.length === 0 ? (
            <Empty
              icon={isSearchMiss ? SearchXIcon : UsersIcon}
              style={{ paddingBlock: 48 }}
              description={t(
                isSearchMiss ? 'workspaces.addModal.noMatch' : 'workspaces.addModal.empty',
              )}
            />
          ) : (
            candidates.map((candidate) => (
              <CandidateRow
                candidate={candidate}
                key={candidate.userId}
                selected={selected.includes(candidate.userId)}
                onToggle={toggle}
              />
            ))
          )}
        </div>
      </div>

      {picked.length > 0 ? (
        <Flexbox paddingInline={16} style={{ paddingBlockEnd: 8 }}>
          <div
            aria-label={t('workspaces.addModal.selectedCount', { count: picked.length })}
            {...stylex.props(styles.selectionSummary)}
          >
            {picked.map((person) => (
              <Tag
                closable
                key={person.userId}
                shape={'round'}
                size={'small'}
                variant={'borderless'}
                onClose={() => toggle(person.userId)}
              >
                {person.name}
              </Tag>
            ))}
          </div>
        </Flexbox>
      ) : null}

      <div {...stylex.props(styles.footer)}>
        <Flexbox horizontal flex={1} gap={8}>
          <Select
            value={role}
            options={[
              { label: t('workspaces.role.member'), value: 'member' },
              { label: t('workspaces.role.admin'), value: 'admin' },
            ]}
            onChange={(value) => setRole(value === 'admin' ? 'admin' : 'member')}
          />
        </Flexbox>
        <Button onClick={() => close()}>{t('cancel', { ns: 'common' })}</Button>
        <Button
          disabled={selected.length === 0}
          loading={submitting}
          type={'primary'}
          onClick={handleConfirm}
        >
          {selected.length > 0
            ? t('workspaces.addModal.confirmCount', { count: selected.length })
            : t('workspaces.addModal.confirm')}
        </Button>
      </div>
    </Flexbox>
  );
});

AddMemberModal.displayName = 'AdminAddWorkspaceMemberModal';

export default AddMemberModal;
