import { isPlainObject } from 'es-toolkit';

const BASE64_OMITTED = '[base64 omitted]';
/** Media bytes in a data URL. The prefix is bounded, or a repeated one takes quadratic time. */
const MEDIA_DATA_URL = /(data:(?:image|audio)\/[^,\s"]{0,200};base64,)[\w+/=-]+/gi;

/** Long enough not to be an ID, a hash or a word, which the model can use. */
const isBase64 = (value: unknown) =>
  typeof value === 'string' && value.length >= 256 && /^[\w+/=\r\n-]+$/.test(value);
const isMediaBlock = (value: any) => value?.type === 'image' || value?.type === 'audio';

/** JSON with sorted keys, to compare values as strings. */
const canonical = (value: unknown, keepEmptyFields = true) =>
  JSON.stringify(value, (_, field) =>
    isPlainObject(field)
      ? Object.fromEntries(
          Object.entries(field)
            .filter(([, item]) => keepEmptyFields || (item !== null && item !== undefined))
            .sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : field,
  );

/** A content block, whose structured copy spells out its empty fields and still has its bytes. */
const canonicalBlock = (block: any) =>
  `block:${canonical(isMediaBlock(block) ? { ...block, data: BASE64_OMITTED } : block, false)}`;

/** Every value a text gives the model: itself, and what it is the JSON of. */
const valuesOfText = (text: string) => {
  const values = [canonical(text)];
  try {
    values.push(canonical(JSON.parse(text)));
  } catch {
    // Not JSON
  }
  return values;
};

/** The structured values that each block written to the text already gives the model. */
const valuesOfBlocks = (blocks: any[]) =>
  blocks.flatMap((block) => {
    switch (block?.type) {
      case 'text': {
        // An empty text is left out of the content
        return block.text ? [new Set([...valuesOfText(block.text), canonicalBlock(block)])] : [];
      }
      case 'audio':
      case 'image':
      case 'resource':
      case 'resource_link': {
        return [new Set([canonicalBlock(block)])];
      }
      default: {
        return [];
      }
    }
  });

/** The ways a block can give this value. A media copy counts only if it has bytes to compare. */
const formsOf = (value: any) => {
  const forms = [canonical(value)];
  if (isPlainObject(value) && (!isMediaBlock(value) || isBase64(value.data)))
    forms.push(canonicalBlock(value));
  return forms;
};

/** Whether the text of a result already tells the model all of a structured value. */
const carries = (content: string, blocks: Set<string>[], value: unknown) => {
  const forms = formsOf(value);
  const isGivenBy = (values: Set<string>, wanted: string[]) =>
    wanted.some((form) => values.has(form));
  if ([new Set(valuesOfText(content)), ...blocks].some((values) => isGivenBy(values, forms)))
    return true;
  if (!Array.isArray(value) || value.length === 0) return false;

  // One block per item, in order: a list may repeat an item
  let next = 0;
  return value.every((item) => {
    const wanted = formsOf(item);
    while (next < blocks.length) if (isGivenBy(blocks[next++], wanted)) return true;
    return false;
  });
};

/** JSON for the model, which cannot read an image or audio from its base64. */
const stringifyWithoutMediaBytes = (value: unknown) =>
  JSON.stringify(value, function (this: any, key: string, field: unknown) {
    if (typeof field !== 'string') return field;

    const isMediaField =
      (key === 'data' || key === 'blob' || key === 'base64') &&
      (isMediaBlock(this) ||
        /^(?:image|audio)\//i.test(this.mimeType ?? this.mime_type ?? this.media_type));
    if (isMediaField && isBase64(field)) return BASE64_OMITTED;

    return field.replaceAll(MEDIA_DATA_URL, `$1${BASE64_OMITTED}`);
  });

/**
 * What the model reads of an MCP call the server or a device ran: the text of
 * its content blocks, as the client path gives it. The raw `CallToolResult`
 * stays in the tool message's state for the UI (MCP Apps, the Debug pane):
 * serializing it here sent every text block to the model twice, and its `_meta`
 * too.
 *
 * A result without an MCP App view adds its `structuredContent` unless the
 * blocks clearly express it already: repeating some of it is better than hiding
 * some. The MCP spec asks tools to return it as text too, and the Python SDKs do
 * so in their own way: a return value that is not an object is wrapped as
 * `{ result }`, a list gets one block per item, and a returned content block is
 * repeated with its base64. A view's result gives its text only: MCP Apps keeps
 * structured output for the view.
 */
export const toMcpModelContent = (result: any): string => {
  const state = result?.state;
  if (!state || typeof state !== 'object' || typeof result.content !== 'string')
    return JSON.stringify(result);

  const { mcpApp, structuredContent } = state;
  if (mcpApp || structuredContent === undefined || structuredContent === null)
    return result.content;

  const isWrapped =
    Object.keys(structuredContent).length === 1 && structuredContent.result !== undefined;
  let structured: string;
  try {
    const blocks = valuesOfBlocks(Array.isArray(state.content) ? state.content : []);
    if (
      result.content &&
      (carries(result.content, blocks, structuredContent) ||
        (isWrapped && carries(result.content, blocks, structuredContent.result)))
    )
      return result.content;
    structured = stringifyWithoutMediaBytes(structuredContent);
  } catch {
    // Thousands of nested levels overflow the stack of a replacer, but not of plain JSON
    structured = JSON.stringify(structuredContent);
  }

  return result.content ? `${result.content}\n\n${structured}` : structured;
};
