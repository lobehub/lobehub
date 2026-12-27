import type { SkillItem, SkillResourceTreeNode } from '@lobechat/types';
import { stringify } from 'yaml';

import { composeSkillMarkdown, parseSkillMarkdownFrontmatter } from '@/utils/skillMarkdown';

/** The library stores `SKILL.md` without its front matter: put the fields it kept back. */
export const librarySkillMarkdown = ({
  content,
  description,
  name,
}: Pick<SkillItem, 'content' | 'description' | 'name'>): string => {
  const body = content ?? '';
  if (parseSkillMarkdownFrontmatter(body).frontmatter) return body;
  return composeSkillMarkdown(stringify({ name, ...(description && { description }) }), body);
};

/** The tree's files with their text; `fallback` stands in for one that has none to show. */
export const flattenSkillFiles = (
  nodes: SkillResourceTreeNode[] = [],
  fallback = '',
): { content: string; path: string }[] =>
  nodes.flatMap((node) =>
    node.type === 'directory'
      ? flattenSkillFiles(node.children, fallback)
      : [{ content: node.content ?? fallback, path: node.path }],
  );
