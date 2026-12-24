/**
 * Input slots mark the parts of a prompt template the user fills in, written as
 * `[[hint]]` (`Review the source of [[repository URL]]`). Only templates such as
 * opening questions are parsed; `[[ ]]` a user types or pastes stays as written.
 *
 * This module has no editor dependency, so surfaces that only display a template
 * can use it without loading Lexical.
 */
export type InputTemplateSegment = { hint: string; type: 'slot' } | { text: string; type: 'text' };

export const INPUT_SLOT_NODE_TYPE = 'input-slot';

/** NodeState key a slot keeps when it is stored as a plain text node. */
export const INPUT_SLOT_STATE_KEY = 'inputSlot';

/**
 * Lexical's IS_UNMERGEABLE detail flag. Without it Lexical merges the stored text
 * node into the text before it, and the slot state is lost.
 */
const UNMERGEABLE_DETAIL = 2;

const SLOT_REGEX = /\[\[([^\n[\]]+)\]\]/g;

export const formatInputSlot = (hint: string) => `[[${hint}]]`;

export const parseInputTemplate = (template: string): InputTemplateSegment[] => {
  const segments: InputTemplateSegment[] = [];
  let lastIndex = 0;

  for (const match of template.matchAll(SLOT_REGEX)) {
    const hint = match[1].trim();
    if (!hint) continue;
    if (match.index > lastIndex)
      segments.push({ text: template.slice(lastIndex, match.index), type: 'text' });
    segments.push({ hint, type: 'slot' });
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < template.length) segments.push({ text: template.slice(lastIndex), type: 'text' });
  return segments;
};

interface SerializedNode {
  [key: string]: any;
  children?: SerializedNode[];
  type: string;
}

const toStoredSlot = ({ hint, text }: { hint: string; text: string }): SerializedNode => ({
  $: { [INPUT_SLOT_STATE_KEY]: hint },
  detail: UNMERGEABLE_DETAIL,
  format: 0,
  mode: 'normal',
  style: '',
  text: text === hint ? formatInputSlot(hint) : text,
  type: 'text',
  version: 1,
});

/** Editor document for a template, or `undefined` when it has no slot to fill. */
export const createInputTemplateDocument = (template: string) => {
  const lines = template.split('\n').map(parseInputTemplate);
  if (!lines.some((segments) => segments.some((segment) => segment.type === 'slot'))) return;

  return {
    root: {
      children: lines.map((segments) => ({
        children: segments.map((segment) =>
          segment.type === 'slot'
            ? toStoredSlot({ hint: segment.hint, text: segment.hint })
            : {
                detail: 0,
                format: 0,
                mode: 'normal',
                style: '',
                text: segment.text,
                type: 'text',
                version: 1,
              },
        ),
        direction: null,
        format: '',
        indent: 0,
        type: 'paragraph',
        version: 1,
      })),
      direction: null,
      format: '',
      indent: 0,
      type: 'root',
      version: 1,
    },
  };
};

const storeSlots = (node: SerializedNode): SerializedNode => {
  if (node.type === INPUT_SLOT_NODE_TYPE)
    return { ...toStoredSlot({ hint: node.hint, text: node.text }), format: node.format ?? 0 };
  if (!node.children) return node;

  const children = node.children.map(storeSlots);
  return children.some((child, index) => child !== node.children![index])
    ? { ...node, children }
    : node;
};

/**
 * Rewrites slot nodes as plain text nodes before a document leaves the composer
 * (message, draft, input history). A client that does not know the slot node would
 * fail to parse the whole document; as text it shows exactly what the agent gets,
 * and the NodeState lets the composer turn it back into a slot.
 */
export const storeInputSlots = <T>(editorData: T): T => {
  const root = (editorData as { root?: SerializedNode } | null | undefined)?.root;
  if (!root) return editorData;

  const stored = storeSlots(root);
  return stored === root ? editorData : { ...editorData, root: stored };
};
