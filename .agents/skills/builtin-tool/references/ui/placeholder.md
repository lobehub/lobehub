# Placeholder — Skeleton Between Args and Result (optional)

**Lifecycle:** rendered when the args have finished streaming but the executor hasn't returned yet. Disappears when `pluginState` arrives. Bridges the moment of perceived lag.

**Add for** APIs with noticeable execution time: web search, network crawl, file list, large grep. **Skip for** instant ops (status flips, calculator).

## Props (`BuiltinPlaceholderProps<Args>`)

```ts
interface BuiltinPlaceholderProps<T extends Record<string, any> = any> {
  apiName: string;
  args?: T;
  identifier: string;
}
```

No `pluginState` — Placeholder lives entirely in the "executing" gap.

## Search placeholder

The [search placeholder](../../../../../packages/builtin-tool-web-browsing/src/client/Placeholder/Search.tsx) shows the query as soon as it arrives and reserves space for the result cards. Reuse that layout. For new styles follow the [StyleX example](shared-rules.md#styling) instead of copying the legacy style factory.

## Placeholder rules

- **Mirror the eventual Render's layout.** When the result arrives the Placeholder unmounts and the Render mounts; if they share dimensions, the chat doesn't jump.
- Use `Skeleton` from `@lobehub/ui` with the dimensions of the expected content.
- Embed any args you have (e.g. the query text) — context helps the user know what's loading.
- Pulse with `shinyTextStyles.shinyText` if the Placeholder includes literal text.

## Placeholder registry — `client/Placeholder/index.ts`

```ts
import { WebBrowsingApiName } from '../../types';
import CrawlMultiPages from './CrawlMultiPages';
import CrawlSinglePage from './CrawlSinglePage';
import { Search } from './Search';

export const WebBrowsingPlaceholders = {
  [WebBrowsingApiName.crawlMultiPages]: CrawlMultiPages,
  [WebBrowsingApiName.crawlSinglePage]: CrawlSinglePage,
  [WebBrowsingApiName.search]: Search,
};

export { CrawlMultiPages, CrawlSinglePage, Search };
```
