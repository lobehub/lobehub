export interface PersonaSectionEdit {
  /** Markdown under the heading; empty removes the section. */
  content: string;
  heading: string;
  /** Label of the section it replaces, or an empty string for a new section. */
  target: string;
}

/**
 * Cuts a persona at its headings. Joining the pieces gives the text back unchanged, so a section
 * nobody edits stays exactly as it was.
 */
export const splitPersona = (persona: string): string[] => {
  // Personas are usually `# title` + `##` sections; some use `#` for the sections themselves.
  const level = /^## /m.test(persona) ? '##' : '#';
  return persona.split(new RegExp(`^(?=${level} )`, 'm')).filter(Boolean);
};

/** The persona as shown to the model, each section under the label an edit refers to. */
export const labelPersona = (persona: string) =>
  splitPersona(persona)
    .map((section, index) => `[S${index + 1}]\n${section.trim()}`)
    .join('\n\n');

const headingOf = (section: string) => /^#+ (.*)/.exec(section)?.[1].trim();

const findSection = (sections: string[], { heading, target }: PersonaSectionEdit) => {
  const label = /^S(\d+)$/.exec(target)?.[1];
  if (label) return Number(label) - 1;
  // Sent as a new section although the persona has one of that name: it is that section's update.
  const title = heading.replace(/^#+\s*/, '').trim();
  return title ? sections.findIndex((section) => headingOf(section) === title) : -1;
};

const renderSection = ({ content, heading }: PersonaSectionEdit, level: string) => {
  const title = heading.replace(/^#+\s*/, '').trim();
  // Models tend to repeat the heading at the start of the content.
  const [first, ...rest] = content.trim().split('\n');
  const body = first.replace(/^#+\s*/, '').trim() === title ? rest.join('\n').trim() : content;
  return [title && `${level} ${title}`, body.trim()].filter(Boolean).join('\n\n');
};

/** Puts the edited sections into the persona and leaves every other section as it is. */
export const applyPersonaEdits = (persona: string, edits: PersonaSectionEdit[]): string => {
  const sections = splitPersona(persona);
  const added: string[] = [];

  for (const edit of edits) {
    const index = findSection(sections, edit);
    const current = sections[index];
    if (current === undefined) {
      // A label that does not exist is a new section, as long as it says something.
      if (edit.content.trim()) added.push(renderSection(edit, '##'));
      continue;
    }
    if (!edit.content.trim()) {
      sections[index] = '';
      continue;
    }
    const [, level, title] = /^(#+) (.*)/.exec(current) ?? [];
    sections[index] =
      renderSection({ ...edit, heading: level ? edit.heading || title : '' }, level ?? '##') +
      (/\s*$/.exec(current)?.[0] || '');
  }

  if (added.length === 0) return sections.join('').trim();
  return [sections.join('').trim(), ...added].filter(Boolean).join('\n\n');
};
