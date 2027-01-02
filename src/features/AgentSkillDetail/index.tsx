'use client';

import { type SkillResourceTreeNode } from '@lobechat/types';
import { Github } from '@lobehub/icons';
import { ActionIcon, Flexbox, Icon } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { DotIcon, ExternalLinkIcon } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import MarketSkillIcon from '@/components/MarketSkillIcon';
import PublishedTime from '@/components/PublishedTime';
import { ArticleSkeleton } from '@/components/Skeleton';
import SkillAvatar from '@/components/SkillAvatar';
import { ICON_DISPLAY_SIZE } from '@/const/iconSize';
import FileTree, { FileTreeSkeleton } from '@/features/FileTree';
import { useToolStore } from '@/store/tool';
import { densityTokens } from '@/styles/density.stylex';

import ContentViewer from './ContentViewer';
import { GitHubSkillSource, GitHubSkillUpdate, hasGitHubSource } from './GitHubSkillUpdate';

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
   * left, so the header block reads as one row aligned with the icon instead of
   * a loose paragraph hanging beside it.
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

interface AgentSkillDetailProps {
  skillId: string;
}

const buildContentMap = (nodes: SkillResourceTreeNode[] = []): Record<string, string> => {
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

const AgentSkillDetail = memo<AgentSkillDetailProps>(({ skillId }) => {
  const { t } = useTranslation('setting');
  const [selectedFile, setSelectedFile] = useState('SKILL.md');
  const { data, isLoading } = useToolStore((s) => s.useFetchAgentSkillDetail)(skillId);

  const skillDetail = data?.skillDetail;
  const resourceTree = data?.resourceTree;
  const contentMap = useMemo(() => buildContentMap(resourceTree), [resourceTree]);

  if (isLoading) {
    return (
      <Flexbox style={{ height: '100%', overflow: 'hidden' }}>
        <div {...stylex.props(styles.meta)}>
          <ArticleSkeleton rows={1} style={{ margin: 0 }} title={220} />
        </div>
        <Flexbox horizontal style={{ flex: 1, overflow: 'hidden' }}>
          <div {...stylex.props(styles.left)}>
            <FileTreeSkeleton rows={9} />
          </div>
          <div {...stylex.props(styles.divider)} />
          <div {...stylex.props(styles.right)}>
            <ArticleSkeleton rows={8} style={{ padding: 16 }} />
          </div>
        </Flexbox>
      </Flexbox>
    );
  }

  const version = skillDetail?.manifest?.version;
  const description = skillDetail?.description || skillDetail?.manifest?.description;
  const repository = skillDetail?.manifest?.repository;
  const sourceUrl = skillDetail?.manifest?.sourceUrl;

  return (
    <Flexbox style={{ height: '100%', overflow: 'hidden' }}>
      {skillDetail && (
        <div {...stylex.props(styles.meta)}>
          <Flexbox horizontal align={'center'} gap={12}>
            {skillDetail.source === 'market' ? (
              <MarketSkillIcon
                fallback={<SkillAvatar size={40} />}
                identifier={skillDetail.identifier}
                name={skillDetail.name}
                size={ICON_DISPLAY_SIZE.md}
              />
            ) : (
              <SkillAvatar size={40} />
            )}
            <Flexbox
              className={stylex.props(styles.headerText).className}
              flex={1}
              justify={'space-between'}
            >
              <Flexbox
                horizontal
                align={'center'}
                className={stylex.props(styles.description).className}
                gap={4}
              >
                <span {...stylex.props(styles.name)}>{skillDetail.name}</span>
                {version && (
                  <>
                    <Icon icon={DotIcon} />
                    <span>v{version}</span>
                  </>
                )}
                <Icon icon={DotIcon} />
                {t('agentSkillDetail.updatedAt')}{' '}
                <PublishedTime
                  date={new Date(skillDetail.updatedAt).toISOString()}
                  template={'MMM DD, YYYY'}
                />
              </Flexbox>
              {description && <p {...stylex.props(styles.description)}>{description}</p>}
            </Flexbox>
            {hasGitHubSource(skillDetail) ? (
              <Flexbox horizontal align="center" flex="none" gap={4}>
                <GitHubSkillUpdate skill={skillDetail} />
                <GitHubSkillSource skill={skillDetail} />
              </Flexbox>
            ) : (
              (repository || sourceUrl) && (
                <Flexbox horizontal align={'center'} gap={2} style={{ flexShrink: 0 }}>
                  {repository && (
                    <a href={repository} rel="noreferrer" target={'_blank'}>
                      <ActionIcon
                        fill={cssVar.colorTextDescription}
                        icon={Github}
                        size={'small'}
                        title={t('agentSkillDetail.repository')}
                      />
                    </a>
                  )}
                  {sourceUrl && (
                    <a href={sourceUrl} rel="noreferrer" target={'_blank'}>
                      <ActionIcon
                        icon={ExternalLinkIcon}
                        size={'small'}
                        title={t('agentSkillDetail.sourceUrl')}
                      />
                    </a>
                  )}
                </Flexbox>
              )
            )}
          </Flexbox>
        </div>
      )}
      <Flexbox horizontal style={{ flex: 1, overflow: 'hidden' }}>
        <div {...stylex.props(styles.left)}>
          <FileTree
            resourceTree={resourceTree || []}
            selectedFile={selectedFile}
            onSelectFile={setSelectedFile}
          />
        </div>
        <div {...stylex.props(styles.divider)} />
        <div {...stylex.props(styles.right)} key={selectedFile}>
          <ContentViewer
            contentMap={contentMap}
            selectedFile={selectedFile}
            skillDetail={skillDetail}
          />
        </div>
      </Flexbox>
    </Flexbox>
  );
});

AgentSkillDetail.displayName = 'AgentSkillDetail';

export default AgentSkillDetail;
