'use client';

import { type SkillResourceTreeNode } from '@lobechat/types';
import { Github } from '@lobehub/icons';
import { ActionIcon, Avatar, Flexbox, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { DotIcon, ExternalLinkIcon } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import PublishedTime from '@/components/PublishedTime';
import { ArticleSkeleton } from '@/components/Skeleton';
import ContentViewer from '@/features/AgentSkillDetail/ContentViewer';
import FileTree from '@/features/FileTree';
import { useDiscoverStore } from '@/store/discover';
import { marketSelectors, skillSelectors } from '@/store/discover/selectors';
import { useToolStore } from '@/store/tool';
import { agentSkillsSelectors } from '@/store/tool/selectors';
import { densityTokens } from '@/styles/density.stylex';
import { type DiscoverSkillDetail as DiscoverSkillDetailType } from '@/types/discover';

const styles = stylex.create({
  description: {
    overflow: 'hidden',
    margin: 0,
    fontSize: '12px',
    lineHeight: '16px',
    color: cssVar.colorTextSecondary,
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  /**
   * Two stacked lines whose combined height matches the 40px avatar on the
   * left, so the header block reads as one row aligned with the icon.
   */
  headerText: {
    overflow: 'hidden',
    height: '40px',
  },
  divider: {
    flexShrink: 0,
    width: '1px',
    backgroundColor: cssVar.colorBorderSecondary,
    backgroundImage: 'none',
  },
  left: {
    overflowY: 'auto',
    flexShrink: 0,
    width: '240px',
    padding: '8px',
  },
  meta: {
    flexShrink: 0,
    padding: densityTokens['--lobe-density-card-padding'],
    borderBlockEndWidth: '1px',
    borderBlockEndStyle: 'solid',
    borderBlockEndColor: cssVar.colorBorderSecondary,
  },
  name: {
    fontSize: densityTokens['--lobe-density-page-title-font-size'],
    fontWeight: 500,
    lineHeight: '20px',
    color: cssVar.colorText,
  },
  right: {
    containerType: 'size',
    overflow: 'auto',
    flex: '1',
  },
});

interface MarketSkillDetailProps {
  identifier: string;
}

const buildContentMap = (nodes: SkillResourceTreeNode[]): Record<string, string> => {
  const map: Record<string, string> = {};
  const walk = (items: SkillResourceTreeNode[]) => {
    for (const node of items) {
      if (node.type === 'file' && node.content !== undefined) {
        map[node.path] = node.content;
      } else if (node.children) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return map;
};

const buildMarketResourceTree = (
  resources?: DiscoverSkillDetailType['resources'],
): { name: string; path: string; type: 'file' }[] => {
  if (!resources) return [];
  return Object.keys(resources)
    .sort()
    .map((path) => ({
      name: path.split('/').pop() || path,
      path,
      type: 'file' as const,
    }));
};

const MarketSkillDetail = memo<MarketSkillDetailProps>(({ identifier }) => {
  const { t } = useTranslation('setting');
  const [selectedFile, setSelectedFile] = useState('SKILL.md');

  // Market data (always fetched for header info + icon)
  const useFetchSkillDetail = useDiscoverStore((s) => s.useFetchSkillDetail);
  const { isLoading, queryKey } = useFetchSkillDetail({ identifier });
  const data = useDiscoverStore(skillSelectors.skillDetail(queryKey));

  // Installed skill data (for full file content)
  const installedSkill = useToolStore(agentSkillsSelectors.getAgentSkillByIdentifier(identifier));
  const { data: installedData } = useToolStore((s) => s.useFetchAgentSkillDetail)(
    installedSkill?.id,
  );

  // Package files of an uninstalled skill, kept in a replica so a reopened
  // detail paints its file tree without downloading the zip again. A failed
  // download falls back to the metadata-only view.
  const useSkillPackageFiles = useDiscoverStore((s) => s.useSkillPackageFiles);
  const { queryKey: packageFilesKey } = useSkillPackageFiles(identifier, !installedSkill);
  const packageFiles = useDiscoverStore(marketSelectors.skillPackageFiles(packageFilesKey));
  const { zipContentMap, zipTree } = useMemo(() => {
    const contentMap: Record<string, string> = {};
    const tree: SkillResourceTreeNode[] = [];
    for (const { content, path } of packageFiles ?? []) {
      contentMap[path] = content;
      tree.push({ content, name: path.split('/').pop() || path, path, type: 'file' });
    }
    return { zipContentMap: contentMap, zipTree: tree };
  }, [packageFiles]);

  const installedResourceTree = useMemo(
    () => installedData?.resourceTree ?? [],
    [installedData?.resourceTree],
  );
  const installedContentMap = useMemo(
    () => buildContentMap(installedResourceTree),
    [installedResourceTree],
  );

  // Pick the best content source: installed > zip > market metadata
  const contentMap = installedResourceTree.length > 0 ? installedContentMap : zipContentMap;
  const resourceTree = useMemo(() => {
    if (installedResourceTree.length > 0) return installedResourceTree;
    if (zipTree.length > 0) return zipTree;
    return buildMarketResourceTree(data?.resources);
  }, [installedResourceTree, zipTree, data?.resources]);

  if (isLoading || !data) {
    return <ArticleSkeleton rows={8} style={{ padding: 16 }} />;
  }

  const { name, icon, version, description, homepage, github } = data;

  const skillDetailForViewer = {
    content: installedData?.skillDetail?.content || data.content,
  } as any;

  return (
    <Flexbox style={{ height: '100%', overflow: 'hidden' }}>
      <div {...stylex.props(styles.meta)}>
        <Flexbox horizontal align={'center'} gap={12}>
          <Avatar avatar={icon || name} shape={'square'} size={40} style={{ flex: 'none' }} />
          <Flexbox
            className={stylex.props(styles.headerText).className}
            flex={1}
            justify={'space-between'}
          >
            <Flexbox horizontal align={'center'} gap={8} justify={'space-between'}>
              <Flexbox
                horizontal
                align={'center'}
                className={stylex.props(styles.description).className}
                gap={4}
              >
                <span {...stylex.props(styles.name)}>{name}</span>
                {version && (
                  <>
                    <Icon icon={DotIcon} />
                    <span>v{version}</span>
                  </>
                )}
                <Icon icon={DotIcon} />
                {t('agentSkillDetail.updatedAt')}{' '}
                <PublishedTime date={data.updatedAt} template={'MMM DD, YYYY'} />
              </Flexbox>
              <Flexbox horizontal align={'center'} gap={2} style={{ flexShrink: 0 }}>
                {github?.url && (
                  <a href={github.url} rel="noreferrer" target={'_blank'}>
                    <ActionIcon
                      fill={cssVar.colorTextDescription}
                      icon={Github}
                      size={'small'}
                      title={t('agentSkillDetail.repository')}
                    />
                  </a>
                )}
                {homepage && (
                  <a href={homepage} rel="noreferrer" target={'_blank'}>
                    <ActionIcon
                      icon={ExternalLinkIcon}
                      size={'small'}
                      title={t('agentSkillDetail.sourceUrl')}
                    />
                  </a>
                )}
              </Flexbox>
            </Flexbox>
            {description && <p {...stylex.props(styles.description)}>{description}</p>}
          </Flexbox>
        </Flexbox>
      </div>
      <Flexbox horizontal style={{ flex: 1, overflow: 'hidden' }}>
        <div {...stylex.props(styles.left)}>
          <FileTree
            resourceTree={resourceTree}
            selectedFile={selectedFile}
            onSelectFile={setSelectedFile}
          />
        </div>
        <div {...stylex.props(styles.divider)} />
        <div {...stylex.props(styles.right)} key={selectedFile}>
          <ContentViewer
            contentMap={contentMap}
            selectedFile={selectedFile}
            skillDetail={skillDetailForViewer}
          />
        </div>
      </Flexbox>
    </Flexbox>
  );
});

MarketSkillDetail.displayName = 'MarketSkillDetail';

export default MarketSkillDetail;
