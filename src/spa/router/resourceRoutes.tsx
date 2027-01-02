'use client';

import {
  BookTextIcon,
  ClipboardListIcon,
  FilePenIcon,
  FilesIcon,
  FileText,
  FolderIcon,
  FrameIcon,
  HardDriveIcon,
  ImageIcon,
  LibraryBigIcon,
  Mic2,
  PaperclipIcon,
  SquarePlay,
} from 'lucide-react';
import type { RouteObject } from 'react-router';

import { BusinessResourceRoutes } from '@/business/client/BusinessDesktopRoutes';
import FileViewerSkeleton from '@/components/Skeleton/FileViewer';
import MemoryContextsSkeleton from '@/components/Skeleton/MemoryContexts';
import PageEditorSkeleton from '@/components/Skeleton/PageEditor';
import ResourceHomeSkeleton from '@/components/Skeleton/ResourceHome';
import { createResourcePermissionSkeleton } from '@/components/Skeleton/ResourcePermission';
import { createSurfaceSkeleton } from '@/components/Skeleton/Surface';
import { skillPageRouteMeta } from '@/features/AgentOwnedSkillModal/routeMeta';
import { artboardPageRouteMeta } from '@/features/Artboard/Library/routeMeta';
import ResourceCategorySkeleton from '@/features/ResourceHome/Skeleton';
import {
  createDocsItemRouteMeta,
  createLibraryRouteMeta,
} from '@/features/ResourceManager/routeMeta';
import {
  assistantSkillsRouteMeta,
  localAgentSkillsRouteMeta,
  skillInstallRouteMeta,
  skillLibraryRouteMeta,
  skillSyncRouteMeta,
} from '@/features/SkillCenter/routeMeta';
import { docsPageLoader } from '@/spa/router/docsPageLoader';
import { libraryTreeLoader } from '@/spa/router/libraryTreeLoader';
import { routeMeta } from '@/spa/router/routeMeta';
import { worksLoader } from '@/spa/router/worksLoader';
import { dynamicElement, dynamicLayout, ErrorBoundary } from '@/utils/router';

// Drive views share the Docs home page: /resource/drive, /resource/drive/images, …
const resourceDriveRoutes: RouteObject[] = [
  { icon: HardDriveIcon, path: 'drive', titleKey: 'navigation.resourceDrive' },
  { icon: FileText, path: 'drive/documents', titleKey: 'navigation.resourceDocuments' },
  { icon: ImageIcon, path: 'drive/images', titleKey: 'navigation.resourceImages' },
  { icon: SquarePlay, path: 'drive/videos', titleKey: 'navigation.resourceVideos' },
  { icon: Mic2, path: 'drive/audios', titleKey: 'navigation.resourceAudios' },
  { icon: FilesIcon, path: 'drive/files', titleKey: 'navigation.resourceFiles' },
  { icon: HardDriveIcon, path: 'drive/:category', titleKey: 'navigation.resourceDrive' },
].map(({ icon, path, titleKey }) => ({
  element: dynamicElement(
    () => import('@/routes/(main)/resource/(home)'),
    `Desktop > Resource > Home > ${path}`,
    { preloadId: 'resource' },
  ),
  handle: { meta: routeMeta({ icon, titleKey }) },
  path,
}));

/**
 * Docs (`/resource`): the home dashboard, the drive, the library gallery and
 * Works share one layout and sidebar; a library opens under `library/:id` with
 * its own sidebar. Shared by the root and the workspace route trees.
 */
export const resourceRoute: RouteObject = {
  children: [
    // Home routes (resource list)
    {
      children: [
        {
          element: dynamicElement(
            () => import('@/routes/(main)/resource/(home)'),
            'Desktop > Resource > Home',
            { preloadId: 'resource' },
          ),
          handle: {
            meta: routeMeta({
              icon: LibraryBigIcon,
              Skeleton: ResourceHomeSkeleton,
              titleKey: 'navigation.resources',
            }),
          },
          index: true,
        },
        ...BusinessResourceRoutes,
        ...resourceDriveRoutes,
        // Legacy /resource/sandbox-storage: kept as a static segment so it does
        // not tie with `/:workspaceSlug/*` on route score; redirects to the drive.
        {
          element: dynamicElement(
            () => import('@/routes/(main)/resource/(home)'),
            'Desktop > Resource > Home > Sandbox Storage',
            { preloadId: 'resource' },
          ),
          handle: {
            meta: routeMeta({ icon: HardDriveIcon, titleKey: 'navigation.resourceDrive' }),
          },
          path: 'sandbox-storage',
        },
        {
          element: dynamicElement(
            () => import('@/routes/(main)/resource/(home)'),
            'Desktop > Resource > Home > Works',
            { preloadId: 'resource' },
          ),
          handle: {
            meta: routeMeta({ icon: ClipboardListIcon, titleKey: 'navigation.resourceWorks' }),
          },
          loader: worksLoader,
          path: 'works',
        },
        // 附件与生成: files that belong to a chat, a Channel, a page or a generation.
        {
          element: dynamicElement(
            () => import('@/routes/(main)/resource/(home)'),
            'Desktop > Resource > Home > Attachments',
            { preloadId: 'resource' },
          ),
          handle: {
            meta: routeMeta({ icon: PaperclipIcon, titleKey: 'navigation.resourceAttachments' }),
          },
          path: 'attachments',
        },
        // Glossary: shared & personal terms built on structured memory entities.
        {
          element: dynamicElement(
            () => import('@/routes/(main)/resource/(home)/glossary'),
            'Desktop > Resource > Glossary',
            { preloadId: 'resource' },
          ),
          handle: {
            meta: routeMeta({
              icon: BookTextIcon,
              Skeleton: MemoryContextsSkeleton,
              titleKey: 'navigation.resourceGlossary',
            }),
          },
          path: 'glossary',
        },
        // Artboards: every board the user can reach, each on its own page.
        {
          element: dynamicElement(
            () => import('@/routes/(main)/resource/(home)/artboards'),
            'Desktop > Resource > Artboards',
            { preloadId: 'resource' },
          ),
          handle: {
            meta: routeMeta({ icon: FrameIcon, titleKey: 'navigation.resourceArtboards' }),
          },
          path: 'artboards',
        },
        // A board opens on its own page (`/artboards/:id`); old links forward there.
        {
          element: dynamicElement(
            () => import('@/features/Artboard/Library/LegacyPathRedirect'),
            'Desktop > Resource > Artboard > Redirect',
          ),
          handle: { legacyRedirect: true },
          path: 'artboards/:id',
        },
        // Library gallery: every library as a cover card; a library itself
        // opens under `library/:id` with its own sidebar.
        {
          element: dynamicElement(
            () => import('@/routes/(main)/resource/(home)/library'),
            'Desktop > Resource > Library Gallery',
            { preloadId: 'resource' },
          ),
          handle: {
            meta: routeMeta({ icon: LibraryBigIcon, titleKey: 'navigation.knowledgeBase' }),
          },
          path: 'library',
        },
        // Legacy /resource/page (pages left the drive): a static segment, since
        // the dynamic `:category` ties with the workspace mirror
        // `/:workspaceSlug/page` on route score and would be swallowed into a
        // slug 404. The page redirects to the Docs home.
        {
          element: dynamicElement(
            () => import('@/routes/(main)/resource/(home)'),
            'Desktop > Resource > Home > Pages',
            { preloadId: 'resource' },
          ),
          handle: {
            meta: routeMeta({ icon: FilePenIcon, titleKey: 'navigation.resourcePages' }),
          },
          path: 'page',
        },
        // A page or file opened inside Docs, over the home dashboard.
        {
          element: dynamicElement(
            () => import('@/routes/(main)/resource/(home)'),
            'Desktop > Resource > Home > page/:id',
            { preloadId: 'resource' },
          ),
          handle: {
            meta: {
              ...createDocsItemRouteMeta(FilePenIcon, 'navigation.resourcePages'),
              // Without its own skeleton the page inherited the Docs list skeleton.
              Skeleton: PageEditorSkeleton,
            },
          },
          loader: docsPageLoader,
          path: 'page/:id',
        },
        {
          element: dynamicElement(
            () => import('@/routes/(main)/resource/(home)'),
            'Desktop > Resource > Home > file/:id',
            { preloadId: 'resource' },
          ),
          handle: {
            meta: {
              ...createDocsItemRouteMeta(FilesIcon, 'navigation.resourceFiles'),
              Skeleton: FileViewerSkeleton,
            },
          },
          loader: docsPageLoader,
          path: 'file/:id',
        },
        // Legacy category paths (/resource/documents, /resource/all, …)
        // redirect into the drive.
        {
          element: dynamicElement(
            () => import('@/routes/(main)/resource/(home)'),
            'Desktop > Resource > Home > Category',
            { preloadId: 'resource' },
          ),
          handle: {
            meta: routeMeta({ icon: LibraryBigIcon, titleKey: 'navigation.resources' }),
          },
          loader: worksLoader,
          path: ':category',
        },
      ],
      element: dynamicElement(
        () => import('@/routes/(main)/resource/(home)/_layout'),
        'Desktop > Resource > Home > Layout',
        { preloadId: 'resource' },
      ),
      handle: { meta: routeMeta({ Skeleton: ResourceCategorySkeleton }) },
    },
    // Library routes (knowledge base detail)
    {
      children: [
        {
          element: dynamicElement(
            () => import('@/routes/(main)/resource/library'),
            'Desktop > Resource > Library',
          ),
          handle: { meta: createLibraryRouteMeta({ icon: LibraryBigIcon }) },
          index: true,
        },
        {
          element: dynamicElement(
            () => import('@/routes/(main)/resource/library/permission'),
            'Desktop > Resource > Library > Permission',
          ),
          handle: {
            meta: createLibraryRouteMeta({
              icon: LibraryBigIcon,
              Skeleton: createResourcePermissionSkeleton(true),
            }),
          },
          path: 'permission',
        },
        {
          element: dynamicElement(
            () => import('@/routes/(main)/resource/library/settings'),
            'Desktop > Resource > Library > Settings',
          ),
          handle: {
            meta: createLibraryRouteMeta({
              icon: LibraryBigIcon,
              Skeleton: createSurfaceSkeleton('form'),
            }),
          },
          path: 'settings',
        },
        // A folder (`folder/<docs_id>`), page (`docs/<docs_id>`) or file
        // (`file/<file_id>`) opened inside the library, all addressed by id.
        // Opened items get the viewer's skeleton instead of the inherited list,
        // and seed the page agent that wraps both viewers.
        ...[
          { icon: FolderIcon, path: 'folder/:folderId' },
          {
            icon: FilePenIcon,
            loader: docsPageLoader,
            path: 'docs/:itemId',
            Skeleton: PageEditorSkeleton,
          },
          {
            icon: FilesIcon,
            loader: docsPageLoader,
            path: 'file/:itemId',
            Skeleton: FileViewerSkeleton,
          },
        ].map(({ icon, loader, path, Skeleton }) => ({
          element: dynamicElement(
            () => import('@/routes/(main)/resource/library'),
            `Desktop > Resource > Library > ${path}`,
          ),
          handle: { meta: createLibraryRouteMeta({ icon, Skeleton }) },
          loader,
          path,
        })),
        // Legacy folder links (`/resource/library/<id>/<folderSlug>`) redirect to `folder/<id>`.
        {
          element: dynamicElement(
            () => import('@/routes/(main)/resource/library/[slug]'),
            'Desktop > Resource > Library > Slug',
          ),
          handle: { meta: createLibraryRouteMeta({ icon: LibraryBigIcon }) },
          path: ':slug',
        },
      ],
      element: dynamicElement(
        () => import('@/routes/(main)/resource/library/_layout'),
        'Desktop > Resource > Library > Layout',
      ),
      loader: libraryTreeLoader,
      path: 'library/:id',
    },
  ],
  element: dynamicElement(
    () => import('@/routes/(main)/resource/_layout'),
    'Desktop > Resource > Layout',
    { preloadId: 'resource' },
  ),
  errorElement: <ErrorBoundary />,
  handle: { meta: routeMeta({ Skeleton: createSurfaceSkeleton('list') }) },
  path: 'resource',
};

/**
 * An artboard's own page (`/artboards/:id`): a full-width canvas without the
 * Docs sidebar, the link replies and the CLI hand out. The list stays in Docs
 * (`/resource/artboards`), where a bare `/artboards` lands. Shared by the
 * root, workspace and mobile route trees.
 */
/**
 * Where skills are managed: the library at the bare `/skills`, `install` for the
 * Marketplace's catalog, `computer/…` and `agent/…` for what one agent can use, and
 * `sync` for this computer against the cloud. `/skills/:id` is one skill by its id, the
 * link skill authoring and `lh skill` hand out. The layout owns the sidebar (a drawer on mobile,
 * which reuses this route).
 */
export const skillPageRoute: RouteObject = {
  children: [
    // The library: every skill of the space and of this computer.
    {
      element: dynamicElement(
        () => import('@/routes/(main)/skills/(index)'),
        'Desktop > Skills > Library',
      ),
      handle: { meta: skillLibraryRouteMeta },
      index: true,
    },
    {
      element: dynamicElement(
        () => import('@/routes/(main)/skills/install'),
        'Desktop > Skills > Install',
      ),
      handle: { meta: skillInstallRouteMeta },
      path: 'install',
    },
    {
      element: dynamicElement(
        () => import('@/routes/(main)/skills/sync'),
        'Desktop > Skills > Sync',
      ),
      handle: { meta: skillSyncRouteMeta },
      path: 'sync',
    },
    {
      element: dynamicElement(
        () => import('@/routes/(main)/skills/computer/[agent]'),
        'Desktop > Skills > Agent on this computer',
      ),
      handle: { meta: localAgentSkillsRouteMeta },
      path: 'computer/:agent',
    },
    {
      element: dynamicElement(
        () => import('@/routes/(main)/skills/agent/[agentId]'),
        'Desktop > Skills > Assistant',
      ),
      handle: { meta: assistantSkillsRouteMeta },
      path: 'agent/:agentId',
    },
    // The link to one skill: it opens beside its assistant's skills, or in the library.
    {
      element: dynamicElement(() => import('@/routes/(main)/skills/[id]'), 'Desktop > Skill'),
      handle: { meta: skillPageRouteMeta },
      path: ':id',
    },
  ],
  element: dynamicLayout(
    () => import('@/routes/(main)/skills/_layout'),
    'Desktop > Skill > Layout',
  ),
  errorElement: <ErrorBoundary />,
  handle: { meta: routeMeta({ Skeleton: createSurfaceSkeleton('detail') }) },
  path: 'skills',
};

export const artboardRoute: RouteObject = {
  children: [
    {
      element: dynamicElement(
        () => import('@/features/Artboard/Library/LegacyPathRedirect'),
        'Desktop > Artboards > Redirect',
      ),
      handle: { legacyRedirect: true },
      index: true,
    },
    {
      element: dynamicElement(() => import('@/routes/(main)/artboards/[id]'), 'Desktop > Artboard'),
      handle: { meta: artboardPageRouteMeta },
      path: ':id',
    },
  ],
  errorElement: <ErrorBoundary />,
  handle: { meta: routeMeta({ Skeleton: createSurfaceSkeleton('detail') }) },
  path: 'artboards',
};
