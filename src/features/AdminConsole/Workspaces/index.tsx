'use client';

import type { AdminWorkspaceListItem, AdminWorkspaceMember } from '@lobechat/types';
import {
  Button,
  Center,
  confirmModal,
  createModal,
  Drawer,
  Empty,
  Flexbox,
  Icon,
  Input,
  Pagination,
  SearchBar,
  Spin,
  Text,
  toast,
} from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { useDebounce } from 'ahooks';
import { PlusIcon } from 'lucide-react';
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import NavHeader from '@/features/NavHeader';
import SettingContainer from '@/features/Setting/SettingContainer';
import { adminConsoleService } from '@/services/adminConsole';
import { useDensityTokens } from '@/styles/density';

import { useAdminWorkspaceMembers, useAdminWorkspaces } from '../hooks/useAdminWorkspaces';
import AddMemberModal from './AddMemberModal';
import { getWorkspaceErrorText } from './errorText';
import MemberRow from './MemberRow';
import { styles } from './style';

/** How long typing settles before a keystroke becomes a workspace query. */
const WORKSPACE_SEARCH_DEBOUNCE_MS = 300;

const CreateWorkspaceForm = memo<{ onCreated: () => void }>(({ onCreated }) => {
  const { t } = useTranslation('adminConsole');
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);

  return (
    <Flexbox gap={12} padding={16}>
      <Text>{t('workspaces.name')}</Text>
      <Input
        placeholder={t('workspaces.namePlaceholder')}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Button
        loading={loading}
        type={'primary'}
        onClick={async () => {
          if (!name.trim()) return;
          setLoading(true);
          try {
            await adminConsoleService.createWorkspace({ name: name.trim() });
            toast.success(t('workspaces.created'));
            onCreated();
          } catch (error) {
            toast.error(getWorkspaceErrorText(error, t));
          } finally {
            setLoading(false);
          }
        }}
      >
        {t('workspaces.createOk')}
      </Button>
    </Flexbox>
  );
});

CreateWorkspaceForm.displayName = 'AdminCreateWorkspaceForm';

const MembersDrawer = memo<{ onClose: () => void; workspace: AdminWorkspaceListItem | null }>(
  ({ onClose, workspace }) => {
    const { t } = useTranslation('adminConsole');
    const { data, isLoading, mutate } = useAdminWorkspaceMembers(workspace?.id ?? null);

    const workspaceId = workspace?.id;

    const openAddMember = () => {
      if (!workspaceId) return;
      createModal({
        content: (
          <AddMemberModal
            workspaceId={workspaceId}
            onAdded={async () => {
              await mutate();
            }}
          />
        ),
        footer: null,
        maskClosable: true,
        styles: {
          // The content owns its paddings: search header, edge-to-edge scroll
          // list, and a divided sticky footer.
          content: { overflow: 'hidden', padding: 0 },
        },
        title: t('workspaces.addModal.title'),
        width: 'min(90vw, 520px)',
      });
    };

    const handleRemove = (member: AdminWorkspaceMember) => {
      if (!workspaceId) return;
      const name = member.fullName || member.username || member.email || member.userId;

      confirmModal({
        cancelText: t('cancel', { ns: 'common' }),
        content: t('workspaces.removeMemberContent', { name }),
        okButtonProps: { danger: true },
        okText: t('workspaces.remove'),
        title: t('workspaces.removeMemberTitle', { name }),
        onOk: async () => {
          try {
            await adminConsoleService.removeWorkspaceMember({
              userId: member.userId,
              workspaceId,
            });
            await mutate();
          } catch (error) {
            // A removed-out-of-band member or a refused owner is a sentence,
            // never the raw procedure code that used to surface here.
            toast.error(getWorkspaceErrorText(error, t));
          }
        },
      });
    };

    const members = data ?? [];

    return (
      <Drawer
        open={Boolean(workspace)}
        placement={'right'}
        title={workspace ? t('workspaces.membersTitle', { name: workspace.name }) : ''}
        width={560}
        onClose={onClose}
      >
        {workspace && (
          <Flexbox gap={16} padding={16}>
            <Flexbox horizontal align={'center'} gap={12} justify={'space-between'}>
              <Text fontSize={12} type={'secondary'}>
                {t('workspaces.membersHint')}
              </Text>
              <Button icon={<Icon icon={PlusIcon} />} type={'primary'} onClick={openAddMember}>
                {t('workspaces.addMember')}
              </Button>
            </Flexbox>

            {isLoading && members.length === 0 ? (
              <Center height={160}>
                <Spin />
              </Center>
            ) : members.length === 0 ? (
              <Empty description={t('workspaces.noMembers')} />
            ) : (
              <Flexbox>
                {members.map((member) => (
                  <MemberRow key={member.userId} member={member} onRemove={handleRemove} />
                ))}
              </Flexbox>
            )}
          </Flexbox>
        )}
      </Drawer>
    );
  },
);

MembersDrawer.displayName = 'AdminWorkspaceMembersDrawer';

const Workspaces = memo(() => {
  const { t } = useTranslation('adminConsole');
  const tokens = useDensityTokens();
  const [page, setPage] = useState(1);
  const [keyword, setKeyword] = useState('');
  const [selected, setSelected] = useState<AdminWorkspaceListItem | null>(null);

  // The input must answer every keystroke; the request waits for typing to
  // settle. Without this, every character became a list request.
  const debouncedKeyword = useDebounce(keyword, { wait: WORKSPACE_SEARCH_DEBOUNCE_MS });

  const { data, isLoading, mutate } = useAdminWorkspaces({ page, q: debouncedKeyword });

  const openCreate = () => {
    createModal({
      content: <CreateWorkspaceForm onCreated={() => void mutate()} />,
      footer: null,
      title: t('workspaces.createTitle'),
    });
  };

  const items = data?.items ?? [];

  return (
    <>
      <NavHeader>
        <Text weight={500}>{t('workspaces.title')}</Text>
      </NavHeader>
      <SettingContainer
        maxWidth={1024}
        paddingBlock={`${tokens.pagePaddingBlockStart}px 128px`}
        paddingInline={tokens.pagePaddingInline}
      >
        <Flexbox gap={16}>
          <Flexbox horizontal align={'center'} gap={12} justify={'space-between'} wrap={'wrap'}>
            <SearchBar
              allowClear
              placeholder={t('workspaces.searchPlaceholder')}
              style={{ flex: '1 1 220px', maxWidth: 320, minWidth: 220 }}
              value={keyword}
              variant={'filled'}
              onInputChange={(value) => {
                setKeyword(value);
                // Page 3 of a keyword that now matches two rows reads as an
                // empty list, so any query change returns to the first page.
                setPage(1);
              }}
            />
            <Button icon={<Icon icon={PlusIcon} />} type={'primary'} onClick={openCreate}>
              {t('workspaces.create')}
            </Button>
          </Flexbox>

          <Text fontSize={12} type={'secondary'}>
            {t('workspaces.membersHint')}
          </Text>

          {isLoading ? (
            <Center height={240}>
              <Spin />
            </Center>
          ) : items.length === 0 ? (
            <Empty
              description={t('workspaces.empty')}
              title={t('workspaces.emptyTitle')}
              action={
                <Button type={'primary'} onClick={openCreate}>
                  {t('workspaces.create')}
                </Button>
              }
            />
          ) : (
            items.map((workspace) => (
              <div
                key={workspace.id}
                {...stylex.props(styles.listRow)}
                role={'button'}
                tabIndex={0}
                onClick={() => setSelected(workspace)}
                onKeyDown={(event) => {
                  // Enter and Space are what a button answers to; Space would
                  // otherwise scroll the page.
                  if (event.key !== 'Enter' && event.key !== ' ') return;
                  event.preventDefault();
                  setSelected(workspace);
                }}
              >
                <div {...stylex.props(styles.listRowMain)}>
                  <Text ellipsis weight={500}>
                    {workspace.name}
                  </Text>
                  <Text ellipsis type={'secondary'}>
                    {workspace.slug}
                  </Text>
                </div>
                <div {...stylex.props(styles.listRowStats)}>
                  <Text type={'secondary'}>
                    {t('workspaces.members', { count: workspace.memberCount })}
                  </Text>
                  <Text type={'secondary'}>
                    {t('workspaces.devices', { count: workspace.deviceCount })}
                  </Text>
                  <Text ellipsis style={{ maxWidth: 200 }} type={'secondary'}>
                    {workspace.ownerUsername ?? workspace.ownerEmail}
                  </Text>
                </div>
              </div>
            ))
          )}

          {!!data && data.total > data.pageSize && (
            <Pagination
              align={'end'}
              current={page}
              pageSize={data.pageSize}
              showSizeChanger={false}
              total={data.total}
              onChange={(nextPage) => setPage(nextPage)}
            />
          )}
        </Flexbox>
      </SettingContainer>

      <MembersDrawer workspace={selected} onClose={() => setSelected(null)} />
    </>
  );
});

Workspaces.displayName = 'AdminWorkspaces';

export default Workspaces;
