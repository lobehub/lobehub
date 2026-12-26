/**
 * Nav key for a route that takes the whole window: the nav panel collapses
 * there without touching the user's saved sidebar preference.
 */
export const FULLSCREEN_NAV_KEY = 'fullscreen';

export const resolveNavPanelKey = (
  pathname: string,
  activeWorkspaceSlug: string | null,
  search = '',
): string => {
  const segments = pathname.split('/').filter(Boolean);
  const isWorkspaceRoute =
    !!activeWorkspaceSlug && segments.length > 0 && segments[0] === activeWorkspaceSlug;
  const routeSegments = isWorkspaceRoute ? segments.slice(1) : segments;
  const [rootSegment, childSegment, grandchildSegment, greatGrandchildSegment] = routeSegments;

  if (rootSegment === 'settings') {
    return isWorkspaceRoute ? 'workspace-settings' : 'settings';
  }

  switch (rootSegment) {
    // An artboard's own page is a canvas: it takes the whole window.
    case 'artboards': {
      return childSegment ? FULLSCREEN_NAV_KEY : 'home';
    }

    case 'agent': {
      // An own skill's page (`/agent/:aid/skills/:skillId`) shares the docs
      // sidebar; the bare `/agent/:aid/skills` is the profile Skills tab.
      const isResourcePage =
        grandchildSegment === 'docs' ||
        (grandchildSegment === 'skills' && !!greatGrandchildSegment);
      return isResourcePage ? 'agent-docs' : 'agent';
    }

    // `community` is the pre-rename URL; it only redirects to `marketplace`.
    case 'community':
    case 'marketplace': {
      return 'discover';
    }

    case 'eval': {
      return childSegment === 'bench' ? 'evalBench' : 'eval';
    }

    case 'group': {
      return 'group';
    }

    case 'image': {
      return 'image';
    }

    case 'memory': {
      return 'memory';
    }

    case 'music': {
      return 'music';
    }

    case 'page': {
      return 'page';
    }

    case 'project': {
      return 'project';
    }

    case 'resource': {
      // An opened file takes the whole window: its own page, or the drive's
      // `?file=` view. A page keeps the Docs sidebar, a library file its tree.
      const isOpenedFile =
        (childSegment === 'file' && !!grandchildSegment) ||
        (childSegment === 'drive' && !!new URLSearchParams(search).get('file'));
      if (isOpenedFile) return FULLSCREEN_NAV_KEY;

      // `/resource/library` is the library gallery under the Docs sidebar; only
      // a concrete library (`/resource/library/:id`) owns the library sidebar.
      return childSegment === 'library' && grandchildSegment ? 'resourceLibrary' : 'resource';
    }

    case 'skills': {
      return 'skills';
    }

    case 'video': {
      return 'video';
    }

    default: {
      return 'home';
    }
  }
};
