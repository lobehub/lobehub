import { isRecord } from './object';

/** Advisory only. The installed connector's permission and CRUD policy
 * must separately authorize automatic use of this exact API. */
export function isDeclaredMcpReadOnly(annotations: unknown) {
  return (
    isRecord(annotations) &&
    annotations.readOnlyHint === true &&
    (annotations.destructiveHint === undefined || annotations.destructiveHint === false)
  );
}

/** MCP Apps metadata belongs to the authorized view, including on embedded
 * resources. Never pass it to model history or a device receipt. */
type ToolResult<Content> = {
  content: Content[];
  isError?: boolean;
  structuredContent?: unknown;
};

export function modelMcpResult<Content>(
  result: ToolResult<Content>,
): ToolResult<Content> | undefined {
  const encoded = JSON.stringify(
    {
      content: result.content,
      isError: result.isError,
      structuredContent: result.structuredContent,
    },
    (key, value) => (key === '_meta' ? undefined : value),
  );
  const limit = 1024 * 1024;
  if (encoded.length > limit || new TextEncoder().encode(encoded).length > limit) return;
  return JSON.parse(encoded);
}

/** Structured-only success is legal, as are scalar results on modern MCP.
 * A compatibility text block may already contain the same serialized value. */
export function withMcpStructuredContent(content: string, value: unknown) {
  const structured = JSON.stringify(value);
  return structured === undefined || content === structured
    ? content
    : [content, structured].filter(Boolean).join('\n');
}
