import type { McpExtraTool, McpToolResult } from '@lobechat/heterogeneous-agents/builtinMcp';
import { z } from 'zod';

/**
 * Proxies one in-app browser api call for a heterogeneous operation. The
 * controller resolves the op → agent binding and forwards to
 * `BrowserControlCtr.runGatewayToolCall` (same funnel as cloud-gateway calls).
 */
export type BrowserMcpToolHandler = (
  operationId: string,
  apiName: string,
  args: Record<string, unknown>,
) => Promise<McpToolResult>;

interface BrowserMcpToolSpec {
  /** `BrowserManifest.api` name the handler forwards to. */
  apiName: string;
  description: string;
  inputSchema: z.ZodRawShape;
  /** MCP-facing tool name (CC sees `mcp__lobe_cc__<name>`). */
  name: string;
  title: string;
}

const tabId = z
  .string()
  .optional()
  .describe(
    'Tab to act on, from browser_list_tabs or browser_navigate(newTab). Omit to use your current tab; naming a tab makes it current. "main" is the first tab.',
  );

/**
 * Mirrors `BrowserManifest.api` from `@lobechat/builtin-tool-browser` — the
 * desktop main deliberately doesn't depend on that renderer-side package
 * (same convention as GatewayConnectionCtr's `BrowserIdentifier` mirror), so
 * the schemas are restated here as zod shapes for the MCP SDK.
 */
export const BROWSER_MCP_TOOLS: BrowserMcpToolSpec[] = [
  {
    apiName: 'navigate',
    description:
      'Open a URL in the in-app browser sidebar, visible to the user in real time. Opens the panel automatically if it is closed. Set newTab=true to open it in a new tab (it becomes your current tab) and keep the current page open, e.g. to compare several pages.',
    inputSchema: {
      newTab: z
        .boolean()
        .optional()
        .describe('Open the URL in a new tab instead of the current one.'),
      tabId,
      url: z.string().describe('Absolute URL to open (http/https).'),
    },
    name: 'browser_navigate',
    title: 'Open URL in in-app browser',
  },
  {
    apiName: 'snapshot',
    description:
      'Capture an accessibility snapshot of the current in-app browser page: interactive elements (links, buttons, inputs, headings) with stable refs like [ref=e12] for use in click/fill. Always snapshot before acting, and re-snapshot after the page changes.',
    inputSchema: { tabId },
    name: 'browser_snapshot',
    title: 'Snapshot in-app browser page',
  },
  {
    apiName: 'click',
    description:
      'Click an element in the in-app browser. Prefer a ref from the latest snapshot; viewport x/y coordinates are a fallback for canvas-like surfaces.',
    inputSchema: {
      ref: z.string().optional().describe('Element ref from the latest snapshot, e.g. "e12".'),
      x: z.number().optional().describe('Viewport x coordinate (only when no ref is available).'),
      y: z.number().optional().describe('Viewport y coordinate (only when no ref is available).'),
      tabId,
    },
    name: 'browser_click',
    title: 'Click element in in-app browser',
  },
  {
    apiName: 'fill',
    description:
      'Fill a text input, textarea, contenteditable or code editor (Monaco, marked [code-editor=monaco] in the snapshot) in the in-app browser identified by a snapshot ref, or choose an option of a native select (combobox) by its value or visible label. A code editor edit is read back before it reports success. Set submit=true to press Enter afterwards.',
    inputSchema: {
      oldText: z
        .string()
        .optional()
        .describe(
          'Code editors only: replace this exact passage, which must occur once, with text. Omit to replace the whole document.',
        ),
      ref: z.string().describe('Element ref from the latest snapshot.'),
      submit: z
        .boolean()
        .optional()
        .describe('Press Enter after filling (submit search/login forms).'),
      text: z.string().describe('Text to fill; for a select, the option value or visible label.'),
      tabId,
    },
    name: 'browser_fill',
    title: 'Fill input in in-app browser',
  },
  {
    apiName: 'press',
    description:
      'Send a key or key combination to the focused element in the in-app browser, e.g. Enter, Tab, ArrowDown, Control+a, Shift+Tab. Use ControlOrMeta for shortcuts that are Cmd on macOS and Ctrl elsewhere (select all, copy, paste, undo).',
    inputSchema: {
      key: z
        .string()
        .describe(
          'Enter, Tab, Escape, Backspace, Delete, Space, ArrowUp/Down/Left/Right, Home, End, PageUp, PageDown, F1–F12 or a single character, optionally prefixed with Control/Alt/Shift/Meta/ControlOrMeta joined by "+", e.g. "ControlOrMeta+a".',
        ),
      tabId,
    },
    name: 'browser_press',
    title: 'Press key in in-app browser',
  },
  {
    apiName: 'scroll',
    description:
      'Scroll the in-app browser page vertically (positive dy scrolls down) or horizontally.',
    inputSchema: {
      dx: z.number().optional().describe('Horizontal pixels to scroll.'),
      dy: z.number().describe('Vertical pixels to scroll. Positive scrolls down.'),
      tabId,
    },
    name: 'browser_scroll',
    title: 'Scroll in-app browser page',
  },
  {
    apiName: 'setViewport',
    description:
      'Lay the in-app browser page out at a fixed viewport size in CSS pixels, e.g. 1440×900 to see the desktop layout or 390×844 for a phone; the panel shows it scaled down to fit. The size stays for later pages in this tab. Omit width and height to go back to the panel size.',
    inputSchema: {
      height: z.number().int().optional().describe('Viewport height in CSS pixels (240–2160).'),
      width: z.number().int().optional().describe('Viewport width in CSS pixels (320–3840).'),
      tabId,
    },
    name: 'browser_set_viewport',
    title: 'Set in-app browser viewport',
  },
  {
    apiName: 'screenshot',
    description:
      'Capture a screenshot of the current in-app browser page. The image is returned to you and also visible to the user.',
    inputSchema: { tabId },
    name: 'browser_screenshot',
    title: 'Screenshot in-app browser page',
  },
  {
    apiName: 'readPage',
    description:
      'Extract the readable text content of the current in-app browser page (for quoting or summarizing). Code editors are appended with their exact text.',
    inputSchema: { tabId },
    name: 'browser_read_page',
    title: 'Read in-app browser page text',
  },
  {
    apiName: 'listTabs',
    description:
      'List the open in-app browser tabs of this conversation with their URLs and titles, marking your current one. The user can open and close tabs too.',
    inputSchema: {},
    name: 'browser_list_tabs',
    title: 'List in-app browser tabs',
  },
  {
    apiName: 'switchTab',
    description:
      'Make another open in-app browser tab your current one, so later calls without tabId act on it. Also brings it into view for the user.',
    inputSchema: { tabId: z.string().describe('Tab from browser_list_tabs.') },
    name: 'browser_switch_tab',
    title: 'Switch in-app browser tab',
  },
  {
    apiName: 'closeTab',
    description:
      'Close an in-app browser tab you no longer need. The main tab cannot be closed. Closing your current tab makes main current.',
    inputSchema: { tabId: z.string().describe('Tab from browser_list_tabs.') },
    name: 'browser_close_tab',
    title: 'Close in-app browser tab',
  },
];

/**
 * Build the MCP tool registrations the desktop mounts on the per-process
 * `AskUserMcpServer` so Claude Code can drive the in-app browser sidebar.
 */
export const buildBrowserMcpTools = (handler: BrowserMcpToolHandler): McpExtraTool[] =>
  BROWSER_MCP_TOOLS.map((tool) => ({
    description: tool.description,
    handler: (operationId, args) => handler(operationId, tool.apiName, args),
    inputSchema: tool.inputSchema,
    name: tool.name,
    title: tool.title,
  }));
