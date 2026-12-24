'use client';

import { Button } from '@lobehub/ui';
import { memo, useLayoutEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useSearchParams } from 'react-router';

import NotFound from '@/components/404';
import { RouteLoading } from '@/components/Skeleton/RouteSegment';
import ResourceAttachments from '@/features/ResourceAttachments';
import ResourceManager from '@/features/ResourceManager';
import UnlinkedFiles from '@/features/ResourceManager/components/UnlinkedFiles';
import { useInitFileCheck } from '@/features/ResourceManager/hooks/useInitFileCheck';
import { useResourceManagerStore } from '@/features/ResourceManager/store';
import WorkGallery from '@/features/WorkGallery';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { FilesTabs } from '@/types/files';

import HomeDashboard from './Home';
import { resolveResourceRoute, RESOURCE_HOME_PATH } from './paths';

const ResourceHomePage = memo(() => {
  const { t } = useTranslation('file');
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useWorkspaceAwareNavigate();
  const [setCategory, setLibraryId] = useResourceManagerStore((s) => [
    s.setCategory,
    s.setLibraryId,
  ]);

  const view = resolveResourceRoute(location.pathname, searchParams);
  const redirectTo = view.kind === 'redirect' ? view.to : null;
  // The bare /resource route is the home dashboard (an opened page or file is
  // overlaid on it); the drive lists files by category under /resource/drive.
  const categoryParam =
    view.kind === 'drive'
      ? view.category
      : view.kind === 'driveUnlinked' || view.kind === 'attachments'
        ? FilesTabs.All
        : FilesTabs.Home;

  useLayoutEffect(() => {
    if (redirectTo) navigate(redirectTo, { replace: true });
  }, [redirectTo, navigate]);

  // Clear libraryId when on home route using useLayoutEffect
  // useLayoutEffect runs synchronously before browser paint, ensuring state is cleared
  // before child components' useEffects run, while avoiding React's setState-in-render error
  // IMPORTANT: Only depend on location.pathname, NOT currentLibraryId to avoid feedback loop
  // When location changes to /resource, clear libraryId
  // Don't clear when location is /library/* (even if this component is still mounted)
  useLayoutEffect(() => {
    const isOnHomeRoute =
      location.pathname === '/resource' || !location.pathname.includes('/library/');
    if (isOnHomeRoute) {
      setLibraryId(undefined);
    }
  }, [setLibraryId, location.pathname]);

  // Sync category from URL using useLayoutEffect
  // IMPORTANT: Only sync if we're actually on the home route (not transitioning to library)
  useLayoutEffect(() => {
    const isOnHomeRoute =
      location.pathname === '/resource' || !location.pathname.includes('/library/');
    if (isOnHomeRoute) {
      setCategory(categoryParam);
    }
  }, [categoryParam, setCategory, location.pathname]);

  // Sync the open item from the URL: `/resource/{file,page}/:id` paths, or
  // the drive explorer's own `?file=` preview.
  const { isItemMissing, isOpeningItem } = useInitFileCheck(
    view.kind === 'file' || view.kind === 'page' ? view.id : null,
    view.kind === 'page',
  );

  if (view.kind === 'works') return <WorkGallery galleryKey={view.galleryKey} />;
  // A file page has no sidebar, so the home dashboard would be a dead end there.
  if (view.kind === 'file' && isItemMissing)
    return (
      <NotFound
        extra={
          <Button
            variant={'primary'}
            onClick={() => navigate(RESOURCE_HOME_PATH, { replace: true })}
          >
            {t('library.backToResources')}
          </Button>
        }
      />
    );
  if (view.kind === 'driveUnlinked') return <ResourceManager content={<UnlinkedFiles />} />;
  // A row opens its file's detail over the list through `?file=`, as the drive does.
  if (view.kind === 'attachments') {
    return <ResourceManager content={<ResourceAttachments tab={view.tab} />} />;
  }

  return (
    <ResourceManager
      content={
        view.kind === 'drive' ? undefined : isOpeningItem ? <RouteLoading /> : <HomeDashboard />
      }
    />
  );
});

ResourceHomePage.displayName = 'ResourceHomePage';

export default ResourceHomePage;
