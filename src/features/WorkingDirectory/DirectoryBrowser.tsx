'use client';

import { ActionIcon, Button, cssVar, Flexbox, Icon, Input, Text, textStyles } from '@lobehub/ui';
import {
  ArrowUpIcon,
  CircleAlertIcon,
  FolderPlusIcon,
  HouseIcon,
  RefreshCwIcon,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import NavItem from '@/features/NavPanel/components/NavItem';
import { shinyTextStyles } from '@/styles';
import { sx } from '@/styles/sx';

import { type DirectorySource, displayedDirectoryPath } from './directorySource';
import { getFolderIcon } from './folderIcons';
import { NewFolderInput } from './NewFolderInput';
import { useDirectoryBrowserState } from './useDirectoryBrowserState';

export interface DirectoryBrowserProps {
  defaultPath?: string;
  /** Above the address bar; the device wording when absent, nothing when `null`. */
  description?: ReactNode;
  error?: string;
  loading: boolean;
  onCancel: () => void;
  onSelect: (path: string) => void;
  /**
   * What a pick carries along, such as an environment: a row of its own above
   * the footer, so the buttons stay on one line however long its labels run.
   */
  pickExtra?: ReactNode;
  source: DirectorySource;
}

/**
 * A refused pick: one plain sentence, with whatever the source said folded
 * behind a toggle — the raw reason helps a report, not the person choosing.
 */
const SubmitError = ({ detail }: { detail: string }) => {
  const { t } = useTranslation('device');
  const [expanded, setExpanded] = useState(false);

  // A new refusal starts folded again.
  useEffect(() => setExpanded(false), [detail]);

  return (
    <Flexbox gap={4} role={'alert'}>
      <Flexbox horizontal align={'center'} gap={6}>
        <Icon color={cssVar.colorError} icon={CircleAlertIcon} />
        <Text type={'danger'}>{t('workingDirectory.useFolderFailed')}</Text>
        <Button size={'small'} variant={'link'} onClick={() => setExpanded((value) => !value)}>
          {t(expanded ? 'workingDirectory.errorDetailHide' : 'workingDirectory.errorDetailShow')}
        </Button>
      </Flexbox>
      {expanded && (
        <Text fontSize={12} style={{ wordBreak: 'break-word' }} type={'secondary'}>
          {detail}
        </Text>
      )}
    </Flexbox>
  );
};

/**
 * Browse folders and pick one — on a device or on the cloud sandbox's drive,
 * whichever the {@link DirectorySource} reads from. Navigation, the new-folder
 * row, and the loading, empty and error states are the same everywhere; what a
 * folder is, and what may be picked, is the source's business.
 */
export const DirectoryBrowser = ({
  defaultPath,
  description,
  error: submitError,
  loading,
  onCancel,
  onSelect,
  pickExtra,
  source,
}: DirectoryBrowserProps) => {
  const { t } = useTranslation('device');
  const { t: tCommon } = useTranslation('common');
  const {
    path,
    draft,
    creatingFolder,
    editPath,
    isPathConfirmed,
    navigate: setDirectoryPath,
    setCreatingFolder,
  } = useDirectoryBrowserState(defaultPath);
  const {
    directory,
    entries,
    error,
    errorLabel,
    hasMore,
    isLoading,
    isLoadingMore,
    isRefreshing,
    loadMore,
    loadingLabel,
    notice,
    refresh,
    retry,
  } = source.useListing(path);
  // A listing that failed — even one that brought its folders back — says
  // nothing trustworthy about this folder, so it can be neither browsed from
  // nor used as listed until a retry succeeds.
  const canUseDirectory = !isLoading && !error && isPathConfirmed(directory?.path);
  const blockedReason = directory ? source.selectBlockedReason?.(directory.path) : undefined;
  const displayedPath = displayedDirectoryPath({
    directoryPath: directory?.path,
    displayPath: source.displayPath,
    draft,
    requestedPath: path,
  });
  // A typed path can be picked without opening it first, and is the way through
  // when a device cannot list its folders: whoever takes the pick checks it.
  const typedPath =
    source.editablePath && (draft !== undefined || !!error) ? displayedPath.trim() : '';
  const pickPath = canUseDirectory ? directory?.path : typedPath || undefined;

  const navigate = (nextPath?: string) => {
    setDirectoryPath(nextPath);
    if (nextPath === path) void retry();
  };

  return (
    <Flexbox gap={16}>
      {description !== null && (
        <Text type={'secondary'}>{description ?? t('workingDirectory.browseDescription')}</Text>
      )}
      <Flexbox horizontal align={'center'} gap={8}>
        <Flexbox horizontal flex={'none'} gap={2}>
          <ActionIcon
            aria-label={t('workingDirectory.home')}
            disabled={loading}
            icon={HouseIcon}
            title={t('workingDirectory.home')}
            onClick={() => navigate()}
          />
          <ActionIcon
            aria-label={t('workingDirectory.parentFolder')}
            disabled={loading || typeof directory?.parentPath !== 'string'}
            icon={ArrowUpIcon}
            title={t('workingDirectory.parentFolder')}
            onClick={() =>
              typeof directory?.parentPath === 'string' &&
              navigate(directory.parentPath || undefined)
            }
          />
          <ActionIcon
            aria-label={t('workingDirectory.refreshFolders')}
            disabled={loading || !directory}
            icon={RefreshCwIcon}
            loading={isRefreshing}
            title={t('workingDirectory.refreshFolders')}
            onClick={() => void refresh()}
          />
        </Flexbox>
        <Input
          aria-label={t('workingDirectory.current')}
          disabled={loading}
          placeholder={t('workingDirectory.placeholder')}
          readOnly={!source.editablePath}
          style={{ flex: 1, minWidth: 0 }}
          value={displayedPath}
          onChange={(event) => editPath(event.target.value)}
          onPressEnter={() => navigate(displayedPath.trim() || undefined)}
        />
        {source.editablePath && (
          <Button disabled={loading} onClick={() => navigate(displayedPath.trim() || undefined)}>
            {t('workingDirectory.openPath')}
          </Button>
        )}
      </Flexbox>
      {directory?.roots && directory.roots.length > 1 && (
        <Flexbox horizontal gap={8} wrap={'wrap'}>
          {directory.roots.map((root) => (
            <Button disabled={loading} key={root} size={'small'} onClick={() => navigate(root)}>
              {root}
            </Button>
          ))}
        </Flexbox>
      )}
      <Flexbox
        aria-busy={isLoading}
        gap={4}
        key={directory?.path ?? path ?? 'home'}
        style={{ height: 'min(320px, 40vh)', overflow: 'auto' }}
      >
        {isLoading ? (
          <Flexbox align={'center'} flex={1} justify={'center'}>
            <span {...sx(shinyTextStyles.shinyText, textStyles.shiny)}>
              {loadingLabel ?? t('workingDirectory.foldersLoading')}
            </span>
          </Flexbox>
        ) : (
          <>
            {notice}
            {creatingFolder && canUseDirectory && directory && (
              <NewFolderInput
                parentPath={directory.path}
                source={source}
                onCancel={() => setCreatingFolder(false)}
                onCreated={(createdPath) => {
                  // Refresh this listing so the new folder shows when the user
                  // steps back up, then open it so it can be used directly.
                  void retry();
                  navigate(createdPath);
                }}
              />
            )}
            {(error ? [] : entries).map((entry) => {
              const disabled = loading || !!entry.disabled;
              const activate = () => navigate(entry.path);

              return (
                <NavItem
                  actions={entry.actions}
                  aria-disabled={disabled}
                  description={entry.description}
                  disabled={disabled}
                  extra={entry.tags}
                  flex={'none'}
                  icon={entry.icon ?? getFolderIcon(entry.name)}
                  key={entry.path + entry.name}
                  role={'button'}
                  tabIndex={disabled ? -1 : 0}
                  title={entry.name}
                  titleColor={cssVar.colorText}
                  onClick={activate}
                  onKeyDown={(event) => {
                    if (!disabled && (event.key === 'Enter' || event.key === ' ')) {
                      event.preventDefault();
                      activate();
                    }
                  }}
                />
              );
            })}
            {error ? (
              <Flexbox align={'center'} gap={8} padding={16} role={'alert'}>
                <Text style={{ textAlign: 'center', whiteSpace: 'normal' }} type={'secondary'}>
                  {errorLabel ?? t(source.listErrorKey ?? 'workingDirectory.foldersLoadFailed')}
                </Text>
                <Button disabled={loading} onClick={() => void retry()}>
                  {tCommon('retry')}
                </Button>
              </Flexbox>
            ) : directory && entries.length === 0 && !creatingFolder ? (
              <Flexbox align={'center'} flex={1} justify={'center'}>
                <Text type={'secondary'}>{t('workingDirectory.foldersEmpty')}</Text>
              </Flexbox>
            ) : null}
            {hasMore && !error && (
              <Button disabled={loading} loading={isLoadingMore} onClick={() => void loadMore()}>
                {t('workingDirectory.loadMoreFolders')}
              </Button>
            )}
          </>
        )}
      </Flexbox>
      {pickExtra}
      {submitError && <SubmitError detail={submitError} />}
      {blockedReason && canUseDirectory && (
        <Text fontSize={12} type={'warning'}>
          {blockedReason}
        </Text>
      )}
      <Flexbox horizontal align={'center'} gap={8} justify={'space-between'} wrap={'wrap'}>
        <Button
          disabled={loading || !canUseDirectory}
          icon={FolderPlusIcon}
          onClick={() => setCreatingFolder(true)}
        >
          {t('workingDirectory.newFolder')}
        </Button>
        <Flexbox horizontal align={'center'} gap={8}>
          <Button disabled={loading} onClick={onCancel}>
            {tCommon('cancel')}
          </Button>
          <Button
            disabled={pickPath === undefined || (canUseDirectory && !!blockedReason)}
            loading={loading}
            variant={'primary'}
            onClick={() => pickPath !== undefined && onSelect(pickPath)}
          >
            {t('workingDirectory.useFolder')}
          </Button>
        </Flexbox>
      </Flexbox>
    </Flexbox>
  );
};
