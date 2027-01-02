'use client';

import { Flexbox } from '@lobehub/ui';
import {
  BookTextIcon,
  ClipboardListIcon,
  FrameIcon,
  HardDriveIcon,
  HouseIcon,
  LibraryBigIcon,
  type LucideIcon,
  PaperclipIcon,
} from 'lucide-react';
import { memo, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { useBusinessResourceCategories } from '@/business/client/features/ResourceCategories';
import { useActiveWorkspaceSlug } from '@/business/client/hooks/useActiveWorkspaceSlug';
import { useArtboardFeature } from '@/features/Artboard/useArtboardFeature';
import NavItem from '@/features/NavPanel/components/NavItem';
import { useResourceManagerStore } from '@/features/ResourceManager/store';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { buildWorkspaceAwarePath } from '@/features/Workspace/workspaceAwarePath';
import { useActiveLocation } from '@/hooks/useActiveLocation';

import {
  ARTBOARDS_PATH,
  ATTACHMENTS_PATH,
  DRIVE_PATH,
  GLOSSARY_PATH,
  isDocsPath,
  LIBRARY_INDEX_PATH,
  resolveDocsSection,
  RESOURCE_HOME_PATH,
  WORKS_PATH,
} from '../../paths';

interface SectionItem {
  icon: LucideIcon;
  key: string;
  title: string;
  url: string;
}

/**
 * The Docs sections. Each owns a clearly separate pool — recent activity,
 * every uploaded file, libraries, artboards, Agent output — instead of one
 * mixed list of file types, libraries and business entities.
 */
const CategoryMenu = memo(() => {
  const { t } = useTranslation('file');
  const setMode = useResourceManagerStore((s) => s.setMode);
  const navigate = useWorkspaceAwareNavigate();
  const location = useActiveLocation();
  // The real href carries the workspace prefix too, so a middle-click or
  // "open in new tab" stays in the same workspace as a plain click.
  const workspaceSlug = useActiveWorkspaceSlug();
  // Business categories keep their own routes. Each is a type of Works or a section of its own.
  const businessCategories = useBusinessResourceCategories();
  const activeSection = resolveDocsSection(
    location.pathname,
    businessCategories.filter((category) => !category.section).map((category) => category.url),
  );
  const businessSections = useMemo(
    () => businessCategories.filter((category) => category.section),
    [businessCategories],
  );
  const activeKey =
    activeSection ??
    businessSections.find((category) => isDocsPath(location.pathname, category.url))?.key;
  const { enabled: showArtboards } = useArtboardFeature();

  const items = useMemo<SectionItem[]>(
    () => [
      { icon: HouseIcon, key: 'home', title: t('docs.section.home'), url: RESOURCE_HOME_PATH },
      { icon: HardDriveIcon, key: 'drive', title: t('docs.section.drive'), url: DRIVE_PATH },
      {
        icon: LibraryBigIcon,
        key: 'library',
        title: t('docs.section.library'),
        url: LIBRARY_INDEX_PATH,
      },
      {
        icon: BookTextIcon,
        key: 'glossary',
        title: t('docs.section.glossary'),
        url: GLOSSARY_PATH,
      },
      ...(showArtboards
        ? [
            {
              icon: FrameIcon,
              key: 'artboards' as const,
              title: t('docs.section.artboards'),
              url: ARTBOARDS_PATH,
            },
          ]
        : []),
      ...businessSections.map(({ icon, key, titleKey, url }) => ({
        icon,
        key,
        // Business categories carry a `file` key typed as a plain string.
        title: t(titleKey as never) as string,
        url,
      })),
      { icon: ClipboardListIcon, key: 'works', title: t('docs.section.works'), url: WORKS_PATH },
      {
        icon: PaperclipIcon,
        key: 'attachments',
        title: t('docs.section.attachments'),
        url: ATTACHMENTS_PATH,
      },
    ],
    [businessSections, showArtboards, t],
  );

  return (
    <Flexbox gap={1} paddingInline={4}>
      {items.map((item) => (
        <Link
          key={item.key}
          to={buildWorkspaceAwarePath(item.url, workspaceSlug)}
          onClick={(e) => {
            e.preventDefault();
            setMode('explorer');
            navigate(item.url);
          }}
        >
          <NavItem active={activeKey === item.key} icon={item.icon} title={item.title} />
        </Link>
      ))}
    </Flexbox>
  );
});

CategoryMenu.displayName = 'CategoryMenu';

export default CategoryMenu;
