'use client';

import { Flexbox, Highlighter, Markdown } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { memo, useMemo, useState } from 'react';

import AsyncError from '@/components/AsyncError';
import ArticleSketch from '@/components/Skeleton/Sketch/Article';
import {
  unreadableVersions,
  usePlanSkill,
  useSkillVersion,
} from '@/features/AgentGoals/ProcessControl/BatchPlan/skillVersions';
import { getLanguage } from '@/features/AgentSkillDetail/ContentViewer';
import FileTree from '@/features/FileTree';
import { skillFileTree } from '@/features/SkillViewer/skillFileTree';
import { parseSkillMarkdownFrontmatter } from '@/utils/skillMarkdown';

const SKILL_INDEX = 'SKILL.md';
const MARKDOWN_FILE = /\.mdx?$/i;

const styles = stylex.create({
  tree: {
    position: 'sticky',
    insetBlockStart: '0',
    overflowY: 'auto',
    flex: 'none',
    alignSelf: 'flex-start',
    width: '240px',
    maxHeight: '480px',
    paddingBlock: '4px',
    paddingInlineStart: '0',
    paddingInlineEnd: '8px',
    borderInlineEndWidth: '1px',
    borderInlineEndStyle: 'solid',
    borderInlineEndColor: cssVar.colorBorder,
  },
  viewer: { flex: '1', minWidth: '0' },
});

interface SkillDirectoryProps {
  /** `SKILL.md` as the dossier froze it, read when the skill itself can't be. */
  fallbackContent: string;
  /** Whether the file tree is shown; folded, the viewer takes the full width. */
  filesOpen: boolean;
  /** The skill version under review: its `SKILL.md`, not whatever is latest. */
  revision: number;
  skillId: string;
}

/**
 * The plan skill as a directory: a plan that ships scripts or references is
 * several files, and the owner approving it should be able to read every one.
 * `SKILL.md` shows its body alone — the frontmatter is the library's, not the plan.
 */
const SkillDirectory = memo<SkillDirectoryProps>(
  ({ fallbackContent, filesOpen, revision, skillId }) => {
    const [selectedFile, setSelectedFile] = useState(SKILL_INDEX);
    const { data: skill, isLoading } = usePlanSkill(skillId);
    const {
      data: shipped,
      error,
      isLoading: isVersionLoading,
      mutate,
    } = useSkillVersion(skillId, revision);
    // The package as the reviewed version shipped it, when that version kept its files.
    const files = useMemo(() => shipped?.files ?? skill?.files ?? [], [shipped, skill]);
    const resourceTree = useMemo(() => skillFileTree(files), [files]);
    const contentMap = useMemo(
      () => Object.fromEntries(files.map((file) => [file.path, file.content])),
      [files],
    );

    if (isLoading || isVersionLoading) return <ArticleSketch style={{ paddingInline: 0 }} />;
    // Unread, the fallback and the latest files would pass as this version.
    if (unreadableVersions([{ body: shipped?.content, error }]).length > 0)
      return (
        <AsyncError
          error={error}
          onRetry={() => {
            void mutate();
          }}
        />
      );

    const index = shipped?.content ?? fallbackContent;
    // Folded, the tree can't switch files: the viewer is back on `SKILL.md`.
    const shown = filesOpen ? selectedFile : SKILL_INDEX;

    const content = shown === SKILL_INDEX ? index : contentMap[shown];

    return (
      <Flexbox horizontal gap={20}>
        {filesOpen && (
          <div {...stylex.props(styles.tree)}>
            <FileTree
              resourceTree={resourceTree}
              rootFile={{ label: SKILL_INDEX, path: SKILL_INDEX }}
              selectedFile={selectedFile}
              onSelectFile={setSelectedFile}
            />
          </div>
        )}
        <div {...stylex.props(styles.viewer)}>
          {/* Flush with the section, no frame of their own: documents as prose, the rest as code. */}
          {MARKDOWN_FILE.test(shown) ? (
            <Markdown fontSize={14} key={shown} variant={'chat'}>
              {parseSkillMarkdownFrontmatter(content).body}
            </Markdown>
          ) : (
            <Highlighter key={shown} language={getLanguage(shown)} variant={'filled'}>
              {content ?? ''}
            </Highlighter>
          )}
        </div>
      </Flexbox>
    );
  },
);

SkillDirectory.displayName = 'GateSkillDirectory';

export default SkillDirectory;
