'use client';

import {
  TOOL_RESULT_IMAGE_MAX_HEIGHT,
  ToolResult,
  ToolResultImages,
  ToolResultList,
  ToolResultOutput,
  ToolResultRow,
} from '@lobechat/shared-tool-ui/tool-result';
import type { BuiltinRender, BuiltinRenderProps } from '@lobechat/types';
import { Icon } from '@lobehub/ui';
import { Globe } from 'lucide-react';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import {
  BROWSER_MCP_TOOL_NAMES,
  type BrowserMcpApi,
  isBrowserMcpApiName,
  parseBrowserMcpApi,
} from '../Inspector/browserMcpLabels';
import { type IntrinsicImageSize, reservedImageProps } from './reservedImageProps';

/**
 * A screenshot echoed back by the in-app browser. The MCP handler returns the
 * capture as an image block, the CC adapter lifts it onto `pluginState.images`,
 * and the runtime pipeline uploads it — so by render time `data` (base64) is
 * gone and only the uploaded reference remains. Same lifecycle as `Read` on an
 * image file; see `HeterogeneousToolResultImage`.
 */
interface BrowserMcpImage extends IntrinsicImageSize {
  fileId?: string;
  mediaType?: string;
  url?: string;
}

interface BrowserMcpPluginState {
  images?: BrowserMcpImage[];
}

type BrowserMcpRenderProps = BuiltinRenderProps<unknown, BrowserMcpPluginState, string>;

const uploadedImages = (pluginState?: BrowserMcpPluginState): BrowserMcpImage[] =>
  pluginState?.images?.filter((image) => !!image.url) ?? [];

/**
 * navigate / click / fill / press / scroll all resolve to a one-line outcome the
 * executor already phrased for the model ("Opened https://… — \"Title\""), so
 * the card just presents that line instead of restating the arguments the
 * inspector chip already shows.
 */
const PageRow = memo<{ content?: string }>(({ content }) => {
  if (!content) return null;

  return (
    <ToolResult>
      <ToolResultList>
        <ToolResultRow wrap icon={<Icon icon={Globe} />} title={content} />
      </ToolResultList>
    </ToolResult>
  );
});

PageRow.displayName = 'ClaudeCodeBrowserPageRow';

const PageAction = memo<BrowserMcpRenderProps>(({ content }) => <PageRow content={content} />);

PageAction.displayName = 'ClaudeCodeBrowserPageAction';

/**
 * Screenshot: show the captured page inline. This is the whole point of the
 * call — the agent looked at the page, and the user should see exactly what it
 * saw without unfolding anything (`displayControls` expands this card once the
 * image lands).
 *
 * When the upload failed the adapter leaves an `[Image: …]` placeholder in the
 * content, so fall back to the text rather than rendering an empty card.
 */
const Screenshot = memo<BrowserMcpRenderProps>(({ content, pluginState }) => {
  const { t } = useTranslation('plugin');
  const images = uploadedImages(pluginState);
  if (images.length === 0) return <PageRow content={content} />;

  return (
    <ToolResultImages
      alt={t('builtins.builtin-browser.apiName.screenshot')}
      images={images.map((image) => ({
        url: image.url,
        ...reservedImageProps(image, TOOL_RESULT_IMAGE_MAX_HEIGHT),
      }))}
    />
  );
});

Screenshot.displayName = 'ClaudeCodeBrowserScreenshot';

/**
 * snapshot / readPage return a page dump (a11y tree or article text). Keep it
 * scrollable and collapsed by default — it's context for the model, not
 * something the user reads top to bottom.
 */
const PageDump = memo<BrowserMcpRenderProps>(({ content }) => {
  if (!content) return null;

  return (
    <ToolResult>
      <ToolResultOutput>{content}</ToolResultOutput>
    </ToolResult>
  );
});

PageDump.displayName = 'ClaudeCodeBrowserPageDump';

const RENDER_BY_API: Record<BrowserMcpApi, BuiltinRender> = {
  click: PageAction as BuiltinRender,
  closeTab: PageAction as BuiltinRender,
  fill: PageAction as BuiltinRender,
  listTabs: PageDump as BuiltinRender,
  navigate: PageAction as BuiltinRender,
  press: PageAction as BuiltinRender,
  readPage: PageDump as BuiltinRender,
  screenshot: Screenshot as BuiltinRender,
  scroll: PageAction as BuiltinRender,
  setViewport: PageAction as BuiltinRender,
  snapshot: PageDump as BuiltinRender,
  switchTab: PageAction as BuiltinRender,
};

const renderFor = (apiName: string): BuiltinRender | undefined => {
  const api = parseBrowserMcpApi(apiName);
  return api ? RENDER_BY_API[api] : undefined;
};

const FixedBrowserMcpRenders: Record<string, BuiltinRender> = Object.fromEntries(
  BROWSER_MCP_TOOL_NAMES.map((tool) => [tool, renderFor(tool)!]),
);

export const BrowserMcpRenders: Record<string, BuiltinRender> = new Proxy(FixedBrowserMcpRenders, {
  get: (target, prop) => {
    if (typeof prop !== 'string') return undefined;
    return target[prop] || (isBrowserMcpApiName(prop) ? renderFor(prop) : undefined);
  },
});
