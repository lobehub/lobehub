import { isEqual, isPlainObject, omitBy } from 'es-toolkit';

/** What a device puts in place of media it could not upload (`device-mcp` `content.ts`). */
const MEDIA_UNAVAILABLE = /^\[The MCP tool returned (an image|audio) \(/;
const MEDIA_MIME = /^(image|audio)\//i;
const MEDIA_DATA_URL = /(data:(?:image|audio)\/[^,\s"]*;base64,)[\w+/=-]+/gi;
const BASE64 = /^[\w+/=\s-]+$/;
const BASE64_OMITTED = '[base64 omitted]';

const mediaTypeOf = (mimeType: unknown) =>
  typeof mimeType === 'string' ? MEDIA_MIME.exec(mimeType)?.[1].toLowerCase() : undefined;

const serializes = (text: unknown, value: unknown) => {
  if (typeof text !== 'string') return false;
  if (text === value) return true;
  try {
    return isEqual(JSON.parse(text), value);
  } catch {
    return false;
  }
};

/**
 * A content block by what it tells the model: without protocol metadata and the
 * empty fields its structured copy spells out. Media keeps only its type, since
 * the stored block holds a link in place of the bytes the copy still has, and a
 * media `resource` is stored as an `image` or `audio` block.
 */
const essence = (block: any): unknown => {
  if (!isPlainObject(block)) return block;

  const { _meta, annotations: _annotations, icons: _icons, ...rest } = block as Record<string, any>;
  const fields = omitBy(rest, (value) => value === null || value === undefined);
  if (isPlainObject(fields.resource)) fields.resource = essence(fields.resource);

  const { data, mimeType: _mimeType, resource, ...media } = fields;
  if ((fields.type === 'image' || fields.type === 'audio') && typeof data === 'string')
    return media;
  const storedAs = fields.type === 'resource' && resource?.blob && mediaTypeOf(resource.mimeType);

  return storedAs ? { type: storedAs } : fields;
};

/** Whether a content block already gives the model this structured value. */
const expresses = (block: any, value: unknown) => {
  if (block?.type === 'text' && serializes(block.text, value)) return true;
  if (!isPlainObject(value)) return false;

  const wanted = essence(value) as Record<string, unknown>;
  if (isEqual(essence(block), wanted)) return true;

  const unavailable = block?.type === 'text' && MEDIA_UNAVAILABLE.exec(block.text)?.[1];
  return !!unavailable && isEqual(wanted, { type: unavailable === 'audio' ? 'audio' : 'image' });
};

/** Whether the text of a result already tells the model all of a structured value. */
const carries = (content: string, blocks: any[], value: unknown) => {
  if (serializes(content, value) || blocks.some((block) => expresses(block, value))) return true;
  if (!Array.isArray(value) || value.length === 0) return false;

  // One block per item, in order: a list may repeat an item
  let next = 0;
  return value.every((item) => {
    while (next < blocks.length) if (expresses(blocks[next++], item)) return true;
    return false;
  });
};

/** JSON for the model, which cannot read an image or audio from its base64. */
const stringifyWithoutMediaBytes = (value: unknown) =>
  JSON.stringify(value, function (this: any, key: string, field: unknown) {
    if (typeof field !== 'string') return field;

    const isMediaField =
      (key === 'data' || key === 'blob' || key === 'base64') &&
      (this.type === 'image' ||
        this.type === 'audio' ||
        !!mediaTypeOf(this.mimeType ?? this.mime_type ?? this.media_type));
    if (isMediaField && BASE64.test(field)) return BASE64_OMITTED;

    return field.replaceAll(MEDIA_DATA_URL, `$1${BASE64_OMITTED}`);
  });

/**
 * What the model reads of an MCP call the server or a device ran: the text of
 * its content blocks, as the client path gives it. The raw `CallToolResult`
 * stays in the tool message's state for the UI (MCP Apps, the Debug pane):
 * serializing it here sent every text block to the model twice, and its `_meta`
 * too.
 *
 * A result without an MCP App view adds its `structuredContent` when the blocks
 * do not already express it. The MCP spec asks tools to return it as text too,
 * and the Python SDKs do so in their own way: a return value that is not an
 * object is wrapped as `{ result }`, a list gets one block per item, and a
 * returned content block is repeated with its base64. A view's result gives its
 * text only: MCP Apps keeps structured output for the view.
 */
export const toMcpModelContent = (result: any): string => {
  const state = result?.state;
  if (!state || typeof state !== 'object' || typeof result.content !== 'string')
    return JSON.stringify(result);

  const { mcpApp, structuredContent } = state;
  if (mcpApp || structuredContent === undefined || structuredContent === null)
    return result.content;
  if (!result.content) return stringifyWithoutMediaBytes(structuredContent);

  const blocks = Array.isArray(state.content) ? state.content : [];
  const isWrapped =
    isPlainObject(structuredContent) && isEqual(Object.keys(structuredContent), ['result']);
  if (
    carries(result.content, blocks, structuredContent) ||
    (isWrapped && carries(result.content, blocks, structuredContent.result))
  )
    return result.content;

  return `${result.content}\n\n${stringifyWithoutMediaBytes(structuredContent)}`;
};
