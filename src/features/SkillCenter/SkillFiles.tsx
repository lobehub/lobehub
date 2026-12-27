'use client';

import { Flexbox, Highlighter, Icon, Markdown, Text } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { FileTextIcon } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ICON_SIZE } from '@/const/iconSize';
import { getLanguage } from '@/features/AgentSkillDetail/ContentViewer';
import { parseSkillMarkdownFrontmatter } from '@/utils/skillMarkdown';

const SKILL_MD = 'SKILL.md';
/** More than this and the rest is behind one click. */
const SHOWN_FILES = 8;

const styles = stylex.create({
  file: {
    alignItems: 'center',
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillQuaternary },
    borderColor: 'currentcolor',
    borderRadius: cssVar.borderRadius,
    borderStyle: 'none',
    borderWidth: 0,
    color: cssVar.colorTextSecondary,
    cursor: 'pointer',
    display: 'inline-flex',
    font: 'inherit',
    fontSize: 12,
    gap: 6,
    maxWidth: '100%',
    paddingBlock: 4,
    paddingInline: 8,
  },
  fileOn: {
    backgroundColor: { 'default': cssVar.colorFillTertiary, ':hover': cssVar.colorFillTertiary },
    color: cssVar.colorText,
  },
});

interface SkillFilesProps {
  content: string;
  files?: readonly { content: string; path: string }[];
}

/** What a skill says, and the files it comes with. The panel around it scrolls. */
const SkillFiles = ({ content, files = [] }: SkillFilesProps) => {
  const { t } = useTranslation('setting');
  const [picked, setPicked] = useState(SKILL_MD);
  const [all, setAll] = useState(false);
  // A file picked in another version may not be in this one.
  const file = files.find(({ path }) => path === picked);
  const paths = [SKILL_MD, ...files.map(({ path }) => path)];
  const shown = all ? paths : paths.slice(0, SHOWN_FILES);
  const { body } = parseSkillMarkdownFrontmatter(content);

  return (
    <Flexbox gap={12}>
      <Text fontSize={12} type={'secondary'}>
        {t('skillCenter.panel.content')}
      </Text>
      {files.length > 0 && (
        <Flexbox horizontal gap={4} wrap={'wrap'}>
          {shown.map((path) => {
            const on = path === (file?.path ?? SKILL_MD);
            return (
              <button
                aria-pressed={on}
                key={path}
                type={'button'}
                {...stylex.props(styles.file, on && styles.fileOn)}
                onClick={() => setPicked(path)}
              >
                <Icon icon={FileTextIcon} size={ICON_SIZE.xs} />
                <Text ellipsis fontSize={12}>
                  {path}
                </Text>
              </button>
            );
          })}
          {shown.length < paths.length && (
            <button type={'button'} {...stylex.props(styles.file)} onClick={() => setAll(true)}>
              {t('skillCenter.panel.moreFiles', { count: paths.length - shown.length })}
            </button>
          )}
        </Flexbox>
      )}
      {file && !/\.mdx?$/i.test(file.path) ? (
        <Highlighter wrap language={getLanguage(file.path)} variant={'filled'}>
          {file.content}
        </Highlighter>
      ) : (
        <Markdown fontSize={14} variant={'chat'}>
          {file ? file.content : body}
        </Markdown>
      )}
    </Flexbox>
  );
};

SkillFiles.displayName = 'SkillFiles';

export default SkillFiles;
