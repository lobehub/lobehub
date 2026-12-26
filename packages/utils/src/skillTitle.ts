const FRONT_MATTER = /^\uFEFF?\s*---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/** A heading's words without its markdown: `**Deploy** \`app\` ##` reads `Deploy app`. */
export const cleanSkillTitle = (heading: string | null | undefined): string | undefined =>
  heading
    ?.replaceAll(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replaceAll(/[*`]|\s+#+\s*$/g, '')
    .trim() || undefined;

/**
 * The first-level heading of a `SKILL.md`, which people read as the skill's name. One after the
 * first code block is not looked for: `#` starts a comment in there.
 */
export const extractSkillTitle = (skillMd: string): string | undefined =>
  cleanSkillTitle(
    /^#[ \t]+([^\r\n]+)/m.exec(skillMd.replace(FRONT_MATTER, '').split('```', 1)[0])?.[1],
  );
