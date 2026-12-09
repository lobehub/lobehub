'use client';

import { memo, useLayoutEffect } from 'react';
import { useLocation, useSearchParams } from 'react-router';

import { RouteLoading } from '@/components/Skeleton/RouteSegment';
import ResourceManager from '@/features/ResourceManager';
import { useInitFileCheck } from '@/features/ResourceManager/hooks/useInitFileCheck';
import { useResourceManagerStore } from '@/features/ResourceManager/store';
import WorkGallery from '@/features/WorkGallery';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { FilesTabs } from '@/types/files';

import HomeDashboard from './Home';
import { resolveResourceRoute } from './paths';

const ResourceHomePage = memo(() => {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useWorkspaceAwareNavigate();
  const [setCategory, setLibraryId, mode, currentViewItemId] = useResourceManagerStore((s) => [
    s.setCategory,
    s.setLibraryId,
    s.mode,
    s.currentViewItemId,
  ]);

  const view = resolveResourceRoute(location.pathname, searchParams);
  const redirectTo = view.kind === 'redirect' ? view.to : null;
  // The bare /resource route is the home dashboard (an opened page or file is
  // overlaid on it); the drive lists files by category under /resource/drive.
  const categoryParam = view.kind === 'drive' ? view.category : FilesTabs.Home;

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
  const { isItemMissing } = useInitFileCheck(
    view.kind === 'file' || view.kind === 'page' ? view.id : null,
    view.kind === 'page',
  );

  // An item URL claims `currentViewItemId` before the first paint, but a file
  // waits for its row to pick the viewer; hold the route skeleton meanwhile
  // instead of flashing the Docs home. Going back clears the id, so the home
  // still renders at once there; a missing item falls back to the home as before.
  const isOpeningItem =
    (view.kind === 'file' || view.kind === 'page') &&
    mode === 'explorer' &&
    currentViewItemId === view.id &&
    !isItemMissing;

  if (view.kind === 'works') return <WorkGallery galleryKey={view.galleryKey} />;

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
