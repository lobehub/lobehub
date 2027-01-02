'use client';

import { ActionIcon, Flexbox, Tabs, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { ArrowLeftIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import ContentViewer from '@/features/AgentSkillDetail/ContentViewer';
import FileTree from '@/features/FileTree';
import type { SkillVersion } from '@/services/skill';

import SkillViewer from './index';
import { skillFileTree } from './skillFileTree';
import VersionTimeline from './VersionTimeline';

const SKILL_INDEX = 'SKILL.md';

type SkillTab = 'files' | 'skill' | 'versions';

const styles = stylex.create({
  // The document keeps its own height: the panel around it scrolls, not a box inside.
  content: {
    flex: 'none',
  },
  count: {
    backgroundColor: cssVar.colorFillSecondary,
    borderRadius: 999,
    color: cssVar.colorTextTertiary,
    fontSize: 11,
    lineHeight: '16px',
    marginInlineStart: 6,
    minWidth: 16,
    paddingInline: 5,
    textAlign: 'center',
  },
  fileHead: {
    paddingBlock: 4,
    paddingInline: 16,
  },
  label: {
    alignItems: 'center',
    display: 'inline-flex',
  },
  // In reach however far down the document one has read.
  tabs: {
    backgroundColor: cssVar.colorBgContainer,
    flex: 'none',
    insetBlockStart: 0,
    paddingBlock: 8,
    paddingInline: 16,
    position: 'sticky',
    zIndex: 1,
  },
  tree: {
    paddingInline: 8,
  },
});

export interface SkillTabsProps {
  /** The skill's `SKILL.md`, frontmatter included. */
  content?: string;
  /** Identifies what the canvas shows, e.g. a skill id and its revision. */
  entityId: string;
  /** The skill's other files; one without text to show says so in `content`. */
  files?: readonly { content: string; path: string }[];
  latestVersion?: number | null;
  /** Newest first. Without any there is no tab for them: a folder keeps none. */
  versions?: readonly SkillVersion[];
}

/**
 * A skill in a side panel: `SKILL.md`, its files and its versions under tabs, as a panel has no
 * room for a file tree beside the document. The surface around it scrolls.
 */
const SkillTabs = ({ content, entityId, files, latestVersion, versions }: SkillTabsProps) => {
  const { t } = useTranslation('chat');
  const [tab, setTab] = useState<SkillTab>('skill');
  const [openPath, setOpenPath] = useState<string>();
  const resourceTree = useMemo(() => skillFileTree(files), [files]);
  const openFile = files?.find(({ path }) => path === openPath);
  const hasVersions = !!versions?.length;
  // The versions can go while their tab is open, e.g. when the skill is replaced.
  const shown = tab === 'versions' && !hasVersions ? 'skill' : tab;

  return (
    <>
      <div {...stylex.props(styles.tabs)}>
        <Tabs
          activeKey={shown}
          size={'small'}
          variant={'square'}
          items={[
            { key: 'skill', label: SKILL_INDEX },
            {
              key: 'files',
              label: (
                <span {...stylex.props(styles.label)}>
                  {t('skillViewer.files')}
                  {/* `SKILL.md` is one of the files, as it is in the tree. */}
                  <span {...stylex.props(styles.count)}>{(files?.length ?? 0) + 1}</span>
                </span>
              ),
            },
            ...(hasVersions ? [{ key: 'versions', label: t('skillViewer.versions') }] : []),
          ]}
          onChange={(key) => setTab(key as SkillTab)}
        />
      </div>
      <div {...stylex.props(styles.content)}>
        {shown === 'skill' && <SkillViewer content={content} entityId={entityId} />}
        {shown === 'files' &&
          (openFile ? (
            <>
              <Flexbox horizontal align={'center'} gap={4} {...stylex.props(styles.fileHead)}>
                <ActionIcon
                  aria-label={t('skillViewer.backToFiles')}
                  icon={ArrowLeftIcon}
                  size={'small'}
                  title={t('skillViewer.backToFiles')}
                  onClick={() => setOpenPath(undefined)}
                />
                <Text ellipsis fontSize={13} style={{ fontFamily: cssVar.fontFamilyCode }}>
                  {openFile.path}
                </Text>
              </Flexbox>
              <ContentViewer
                fitContent
                contentMap={{ [openFile.path]: openFile.content }}
                key={openFile.path}
                selectedFile={openFile.path}
              />
            </>
          ) : (
            <div {...stylex.props(styles.tree)}>
              <FileTree
                resourceTree={resourceTree}
                selectedFile={''}
                onSelectFile={(path) =>
                  path === SKILL_INDEX ? setTab('skill') : setOpenPath(path)
                }
              />
            </div>
          ))}
        {shown === 'versions' && (
          <VersionTimeline latestVersion={latestVersion} versions={versions ?? []} />
        )}
      </div>
    </>
  );
};

SkillTabs.displayName = 'SkillTabs';

export default SkillTabs;
