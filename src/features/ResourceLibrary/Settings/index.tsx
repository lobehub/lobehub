'use client';

import type { DropdownItem } from '@lobehub/ui';
import { Breadcrumb, Button, DropdownMenu, Flexbox, Icon, Text } from '@lobehub/ui';
import { Form, type FormGroupItem, useForm } from '@lobehub/ui/form';
import { ChevronRight } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useParams } from 'react-router';

import { useActiveWorkspaceId } from '@/business/client/hooks/useActiveWorkspaceId';
import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { useKnowledgeBaseTransferMenuItem } from '@/business/client/hooks/useKnowledgeBaseTransferMenuItem';
import NotFound from '@/components/404';
import AsyncError from '@/components/AsyncError';
import { RouteLoading } from '@/components/Skeleton/RouteSegment';
import { FORM_STYLE } from '@/const/layoutTokens';
import NavHeader from '@/features/NavHeader';
import { LIBRARY_INDEX_PATH } from '@/features/ResourceHome/paths';
import { useKnowledgeBaseItem } from '@/features/ResourceManager/hooks/useKnowledgeItem';
import { buildLibraryPath } from '@/features/ResourceManager/utils/resourcePath';
import WideScreenContainer from '@/features/WideScreenContainer';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { usePermission } from '@/hooks/usePermission';
import { useResourceManageable } from '@/hooks/useResourceManageable';
import { knowledgeBaseSelectors, useKnowledgeBaseStore } from '@/store/library';
import { useUserStore } from '@/store/user';
import { userProfileSelectors } from '@/store/user/selectors';
import type { KnowledgeBaseItem } from '@/types/knowledgeBase';

import { useLibraryActions } from '../useLibraryActions';
import BasicForm from './BasicForm';

const SettingsBody = memo<{ library: KnowledgeBaseItem }>(({ library }) => {
  const { t } = useTranslation(['file', 'common', 'setting']);
  const form = useForm();
  const navigate = useWorkspaceAwareNavigate();
  const activeWorkspaceId = useActiveWorkspaceId();
  const currentUserId = useUserStore(userProfileSelectors.userId);
  const canManage = useResourceManageable(library.userId);
  const transferItems = useKnowledgeBaseTransferMenuItem(library.id);

  // The list row carries what the detail does not: the manage flag, and the
  // visibility a publish just changed.
  const useFetchKnowledgeBaseList = useKnowledgeBaseStore((s) => s.useFetchKnowledgeBaseList);
  useFetchKnowledgeBaseList();
  const row = useKnowledgeBaseStore((s) =>
    knowledgeBaseSelectors
      .getKnowledgeBaseList()(s)
      ?.find((item) => item.id === library.id),
  ) as (KnowledgeBaseItem & { permissionManageable?: boolean }) | undefined;

  const { confirmDelete, confirmMakePrivate, confirmPublish } = useLibraryActions(library.id, {
    onDeleted: () => navigate(LIBRARY_INDEX_PATH, { replace: true }),
  });

  const visibility = row?.visibility ?? library.visibility;
  const isPrivate = visibility === 'private';
  const isCreator = !!currentUserId && library.userId === currentUserId;

  const groups: FormGroupItem[] = [];
  if (activeWorkspaceId)
    groups.push({
      children: [
        {
          children: isCreator ? (
            <Button onClick={isPrivate ? confirmPublish : confirmMakePrivate}>
              {isPrivate ? t('library.publish') : t('makePrivate', { ns: 'common' })}
            </Button>
          ) : null,
          desc: isPrivate
            ? t('library.settings.visibility.private')
            : t('library.settings.visibility.workspace'),
          label: t('library.settings.visibility.label'),
          minWidth: undefined,
        },
        ...(row?.permissionManageable
          ? [
              {
                children: (
                  <Button onClick={() => navigate(`/resource/library/${library.id}/permission`)}>
                    {t('library.settings.permission.action')}
                  </Button>
                ),
                desc: t('library.settings.permission.desc'),
                label: t('permission.page.entry', { ns: 'setting' }),
                minWidth: undefined,
              },
            ]
          : []),
      ],
      title: t('library.settings.sharing'),
    });

  groups.push({
    children: [
      ...(canManage && transferItems?.length
        ? [
            {
              children: (
                <DropdownMenu items={transferItems as DropdownItem[]}>
                  <Button>{t('library.settings.transfer.action')}</Button>
                </DropdownMenu>
              ),
              desc: t('library.settings.transfer.desc'),
              label: t('library.settings.transfer.label'),
              minWidth: undefined,
            },
          ]
        : []),
      {
        children: (
          <Button danger onClick={confirmDelete}>
            {t('delete', { ns: 'common' })}
          </Button>
        ),
        desc: t('library.settings.delete.desc'),
        label: t('header.actions.deleteLibrary'),
        minWidth: undefined,
      },
    ],
    title: t('library.settings.manage'),
  });

  return (
    <Flexbox gap={24} paddingBlock={16}>
      <BasicForm key={library.id} library={library} />
      <Form
        collapsible={false}
        form={form}
        items={groups}
        itemsType={'group'}
        variant={'filled'}
        {...FORM_STYLE}
      />
    </Flexbox>
  );
});

SettingsBody.displayName = 'LibrarySettingsBody';

/**
 * One knowledge base's settings (`/resource/library/:id/settings`): its name,
 * description and cover, who can see it, and moving or deleting it.
 */
const LibrarySettings = memo(() => {
  const { t } = useTranslation('file');
  const { id = '' } = useParams<{ id: string }>();
  const activeWorkspaceSlug = useActiveWorkspaceSlug();
  const { allowed: canEdit } = usePermission('edit_own_content');
  const { data, error, isLoading, mutate } = useKnowledgeBaseItem(id);

  if (isLoading) return <RouteLoading />;
  if (error && !data) return <AsyncError error={error} variant={'page'} onRetry={() => mutate()} />;
  if (!data) return <NotFound />;

  const libraryPath = buildLibraryPath(id, activeWorkspaceSlug);
  // An agent's own library takes its name and lifetime from the agent.
  if (!canEdit || data.type === 'agent') return <Navigate replace to={libraryPath} />;

  return (
    <Flexbox height={'100%'} width={'100%'}>
      <NavHeader
        styles={{ left: { paddingInlineStart: 24 } }}
        left={
          <Breadcrumb
            separator={<Icon icon={ChevronRight} />}
            items={[
              {
                title: (
                  <Link to={libraryPath}>
                    <Text
                      ellipsis
                      as={'span'}
                      color={'inherit'}
                      style={{ maxWidth: 200 }}
                      weight={500}
                    >
                      {data.name}
                    </Text>
                  </Link>
                ),
              },
              {
                title: (
                  <Text as={'span'} color={'inherit'} weight={500}>
                    {t('library.settings.title')}
                  </Text>
                ),
              },
            ]}
          />
        }
      />
      <Flexbox flex={1} style={{ overflowY: 'auto' }} width={'100%'}>
        <WideScreenContainer>
          <SettingsBody library={data} />
        </WideScreenContainer>
      </Flexbox>
    </Flexbox>
  );
});

LibrarySettings.displayName = 'LibrarySettings';

export default LibrarySettings;
