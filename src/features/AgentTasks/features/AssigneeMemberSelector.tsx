import { canWorkspaceRoleBeTaskAssignee } from '@lobechat/const/rbac';
import { cssVar, Flexbox, Icon, Popover, Text, Tooltip } from '@lobehub/ui';
import { cssVar as sxVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { UserRoundX } from 'lucide-react';
import type { CSSProperties, KeyboardEvent, ReactNode } from 'react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useFetchWorkspaceMembers } from '@/business/client/hooks/useFetchWorkspaceMembers';
import { useWorkspaceMembers } from '@/business/client/hooks/useWorkspaceMembers';
import UserAvatar from '@/components/UserAvatar';
import { ICON_SIZE } from '@/const/iconSize';
import NavItem from '@/features/NavPanel/components/NavItem';
import SkeletonList from '@/features/NavPanel/components/SkeletonList';
import { usePermission } from '@/hooks/usePermission';
import { useTaskStore } from '@/store/task';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import { densityTokens } from '@/styles/density.stylex';
import { densityVars } from '@/styles/densityVars';
import {
  getWorkspaceMemberName,
  getWorkspaceMemberSearchLabels,
} from '@/utils/workspaceMemberName';

import { hasWorkspaceMemberDirectory } from '../shared/memberAssigneeMode';
import { partitionSelfMember } from './assigneeMemberOptions';

interface AssigneeMemberSelectorProps {
  children: ReactNode;
  currentUserId?: string | null;
  fullWidth?: boolean;
  onChange?: (userId: string | null) => void;
  taskCreatorId?: string | null;
  taskIdentifier?: string;
  taskVisibility?: 'private' | 'public' | null;
}

type WorkspaceMemberRow = ReturnType<typeof useWorkspaceMembers>[number];
type MemberOption =
  | { key: 'unassigned'; kind: 'unassigned' }
  | { key: string; kind: 'member'; member: WorkspaceMemberRow };

const styles = stylex.create({
  searchInput: {
    'width': '100%',
    'paddingBlock': densityTokens['--lobe-density-space-xs'],
    'paddingInline': '10px',
    'borderWidth': 0,
    'borderStyle': 'none',
    'borderColor': 'currentcolor',
    'borderBlockEndWidth': '1px',
    'borderBlockEndStyle': 'solid',
    'borderBlockEndColor': sxVar.colorBorderSecondary,

    'fontFamily': 'inherit',
    'fontSize': '13px',
    'color': sxVar.colorText,

    'backgroundColor': 'transparent',
    'backgroundImage': 'none',
    'outline': 'none',

    '::placeholder': {
      color: sxVar.colorTextPlaceholder,
    },
  },
  sectionHeader: {
    paddingBlock: densityTokens['--lobe-density-space2xs'],
    paddingInline: '8px',

    fontSize: '12px',
    lineHeight: 1.4,
    color: sxVar.colorTextTertiary,
  },
});

const memberName = (member: WorkspaceMemberRow) => getWorkspaceMemberName(member);

const toMemberOption = (member: WorkspaceMemberRow) =>
  ({ key: `member:${member.userId}`, kind: 'member', member }) as const;

const matchesSearch = (member: WorkspaceMemberRow, query: string) =>
  getWorkspaceMemberSearchLabels(member).some((label) =>
    (label ?? '').toLowerCase().includes(query),
  );

const triggerStyle: CSSProperties = {
  alignItems: 'center',
  display: 'inline-flex',
  justifyContent: 'center',
  lineHeight: 1,
  maxWidth: '100%',
  minWidth: 0,
};

// `display: contents` keeps the disabled wrapper out of layout, so the trigger
// lays out exactly as when enabled (e.g. a full-width property row stays
// left-aligned instead of shrinking and being centered).
const blockedContentStyle: CSSProperties = { display: 'contents', pointerEvents: 'none' };

const AssigneeMemberSelector = memo<AssigneeMemberSelectorProps>(
  ({
    children,
    currentUserId,
    fullWidth,
    onChange,
    taskCreatorId,
    taskIdentifier,
    taskVisibility,
  }) => {
    const { t } = useTranslation('chat');
    const { allowed: canEditTask, reason } = usePermission('create_content');
    const [key, setKey] = useState(0);
    const [search, setSearch] = useState('');
    const [activeIndex, setActiveIndex] = useState(0);
    const listRef = useRef<HTMLDivElement>(null);

    const updateTask = useTaskStore((state) => state.updateTask);
    const activeWorkspaceId = useActiveWorkspaceId();
    const { isLoading } = useFetchWorkspaceMembers();
    const allMembers = useWorkspaceMembers();
    const selfUserId = useUserStore(userProfileSelectors.userId);
    const creatorId = taskCreatorId ?? selfUserId;
    const members = useMemo(() => {
      // Personal mode has no member directory. Keep only the explicit
      // unassigned option so an existing self-assignment can still be cleared
      // without leaking a stale workspace member list into this picker.
      if (!hasWorkspaceMemberDirectory(activeWorkspaceId)) return [];

      const assignableMembers = allMembers.filter((member) =>
        canWorkspaceRoleBeTaskAssignee(member.role),
      );
      return taskVisibility === 'private'
        ? assignableMembers.filter((member) => member.userId === creatorId)
        : assignableMembers;
    }, [activeWorkspaceId, allMembers, creatorId, taskVisibility]);

    const query = search.trim().toLowerCase();
    const filteredMembers = useMemo(
      () => (query ? members.filter((member) => matchesSearch(member, query)) : members),
      [members, query],
    );
    const unassignedLabel = t('taskList.unassigned');
    const showUnassigned = !query || unassignedLabel.toLowerCase().includes(query);
    // Self sits right under "Unassigned" and out of the workspace member group,
    // so assigning a task to yourself never means scanning the directory.
    const { others: otherMembers, self: selfMember } = useMemo(
      () => partitionSelfMember(filteredMembers, selfUserId),
      [filteredMembers, selfUserId],
    );
    const flatOptions = useMemo<MemberOption[]>(
      () => [
        ...(showUnassigned ? [{ key: 'unassigned', kind: 'unassigned' } as const] : []),
        ...(selfMember ? [toMemberOption(selfMember)] : []),
        ...otherMembers.map((member) => toMemberOption(member)),
      ],
      [otherMembers, selfMember, showUnassigned],
    );
    const optionIndexByKey = useMemo(
      () => new Map(flatOptions.map((option, index) => [option.key, index])),
      [flatOptions],
    );
    const selectedKey = currentUserId ? `member:${currentUserId}` : 'unassigned';

    useEffect(() => {
      if (query) {
        setActiveIndex(0);
        return;
      }
      const selectedIndex = optionIndexByKey.get(selectedKey);
      setActiveIndex(selectedIndex ?? 0);
    }, [optionIndexByKey, query, selectedKey]);

    const handleMemberChange = useCallback(
      (userId: string | null, member?: WorkspaceMemberRow) => {
        if (!canEditTask || userId === (currentUserId ?? null)) return;
        setKey((value) => value + 1);
        setSearch('');
        if (onChange) {
          onChange(userId);
          return;
        }
        if (taskIdentifier)
          void updateTask(
            taskIdentifier,
            { assigneeUserId: userId },
            // Member metadata lives in a business-layer hook the store must not
            // reach for, so the picker hands over what it already has.
            {
              optimisticAssignee: member
                ? {
                    avatar: member.user?.avatar ?? null,
                    id: member.userId,
                    name: memberName(member),
                    type: 'user',
                  }
                : undefined,
            },
          );
      },
      [canEditTask, currentUserId, onChange, taskIdentifier, updateTask],
    );

    const handleSelect = useCallback(
      (option: MemberOption) =>
        option.kind === 'member'
          ? handleMemberChange(option.member.userId, option.member)
          : handleMemberChange(null),
      [handleMemberChange],
    );

    const handleSearchKeyDown = useCallback(
      (event: KeyboardEvent<HTMLInputElement>) => {
        if (flatOptions.length === 0) return;
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setActiveIndex((index) => (index + 1) % flatOptions.length);
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          setActiveIndex((index) => (index - 1 + flatOptions.length) % flatOptions.length);
        } else if (event.key === 'Enter') {
          event.preventDefault();
          const target = flatOptions[activeIndex];
          if (target) handleSelect(target);
        }
      },
      [activeIndex, flatOptions, handleSelect],
    );

    useEffect(() => {
      const active = listRef.current?.querySelector<HTMLElement>(
        `[data-assignee-index="${activeIndex}"]`,
      );
      active?.scrollIntoView({ block: 'nearest' });
    }, [activeIndex]);

    const renderOption = (option: MemberOption) => {
      const optionIndex = optionIndexByKey.get(option.key) ?? 0;
      const active = optionIndex === activeIndex;
      const member = option.kind === 'member' ? option.member : undefined;
      return (
        <div
          data-assignee-index={optionIndex}
          key={option.key}
          onMouseEnter={() => setActiveIndex(optionIndex)}
        >
          <NavItem
            active={active}
            style={{ flexShrink: 0 }}
            title={member ? memberName(member) : unassignedLabel}
            icon={
              member ? (
                <UserAvatar
                  avatar={member.user?.avatar}
                  name={memberName(member)}
                  shape={'circle'}
                  size={22}
                />
              ) : (
                <Icon color={cssVar.colorTextDescription} icon={UserRoundX} size={ICON_SIZE.lg} />
              )
            }
            onClick={() => handleSelect(option)}
          />
        </div>
      );
    };

    // Only permission blocks this picker. The member assignee is the person who
    // owns the outcome, not the executor, so a running task can still change
    // hands — unlike the agent assignee, which stays locked while a run is live.
    const blocked = !canEditTask;
    const currentTriggerStyle = fullWidth ? { ...triggerStyle, width: '100%' } : triggerStyle;
    const trigger = blocked ? (
      <Tooltip title={reason}>
        <div
          style={{ ...currentTriggerStyle, cursor: 'not-allowed', opacity: 0.5 }}
          onClick={(event) => event.stopPropagation()}
        >
          <span style={blockedContentStyle}>{children}</span>
        </div>
      </Tooltip>
    ) : (
      <div style={currentTriggerStyle} onClick={(event) => event.stopPropagation()}>
        {children}
      </div>
    );

    return (
      <Popover
        disabled={blocked}
        key={key}
        placement={'bottomLeft'}
        styles={{ content: { padding: 0, width: 260 } }}
        trigger={'click'}
        content={
          <Flexbox onClick={(event) => event.stopPropagation()}>
            {activeWorkspaceId && (
              <input
                autoFocus
                placeholder={t('taskList.assigneeSearch.memberPlaceholder')}
                value={search}
                {...stylex.props(styles.searchInput)}
                onChange={(event) => setSearch(event.target.value)}
                onKeyDown={handleSearchKeyDown}
              />
            )}
            {activeWorkspaceId && isLoading ? (
              <SkeletonList rows={6} />
            ) : flatOptions.length === 0 ? (
              <Flexbox align={'center'} justify={'center'} padding={16}>
                <Text fontSize={12} type={'secondary'}>
                  {t('taskList.assigneeSearch.memberEmpty')}
                </Text>
              </Flexbox>
            ) : (
              <Flexbox
                gap={densityVars.space2xs}
                padding={densityVars.spaceSm}
                ref={listRef}
                style={{ maxHeight: '50vh', overflowY: 'auto', width: '100%' }}
              >
                {showUnassigned && renderOption({ key: 'unassigned', kind: 'unassigned' })}
                {selfMember && renderOption(toMemberOption(selfMember))}
                {otherMembers.length > 0 && (
                  <div {...stylex.props(styles.sectionHeader)}>
                    {t('taskList.assigneeSelector.workspaceMemberGroup')}
                  </div>
                )}
                {otherMembers.map((member) => renderOption(toMemberOption(member)))}
              </Flexbox>
            )}
          </Flexbox>
        }
      >
        {trigger}
      </Popover>
    );
  },
);

export default AssigneeMemberSelector;
