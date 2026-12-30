/**
 * Options for `gray-matter` that only accept data-only frontmatter.
 *
 * `gray-matter` picks a parser from the language after the opening fence
 * (`---js`, `---javascript`), and its built-in JavaScript engine evaluates the
 * block. Frontmatter here always comes from documents, skills, changelogs and
 * other content files, so treat it as YAML/JSON data and refuse the rest.
 */
export const safeMatterOptions = {
  engines: {
    javascript: () => {
      throw new Error('Executable frontmatter is not supported');
    },
  },
};
