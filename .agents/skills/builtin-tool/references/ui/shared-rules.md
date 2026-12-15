# Shared Style Rules

These apply across every surface.

## The component skeleton

Every surface file is the same shape, so internalize it once instead of re-deriving it per rule. The skeleton below bakes in five mechanical conventions — copy it and fill the body:

```tsx
'use client'; // (a) leaves of the chat tree must not block server rendering

import type { BuiltinInspectorProps, SearchQuery, UniformSearchResponse } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

// (b) type with BuiltinXProps<Args, State> — never widen to `any`.
//     Args = the JSON Schema params, State = the executor's `state` field;
//     they should match <Name>Params / <Name>State from types.ts.
export const SearchInspector = memo<BuiltinInspectorProps<SearchQuery, UniformSearchResponse>>(
  ({ args, pluginState }) => {
    const { t } = useTranslation('plugin'); // (c) all strings from the `plugin` namespace

    // (d) cross-cutting state (loading, streaming buffer) comes from the store,
    //     not props — props only carry args/state/messageId.
    // const buffer = useChatStore((s) => chatToolSelectors.streamingBuffer(messageId)(s));

    return <span>{t('builtins.<identifier>.apiName.search')}</span>;
  },
);
SearchInspector.displayName = 'SearchInspector'; // (e) always memo + displayName
export default SearchInspector;
```

- **(c)** Default an Inspector to `t('builtins.<identifier>.apiName.<api>')` so the row is non-empty while args stream in.
- **(d)** Read the store via Zustand selectors inside the component; see [streaming.md](streaming.md) for the buffer selector.

## Styling

Use [react](../../../react/SKILL.md#styling) for the SPA styling rules. New tool surfaces use StyleX with lobe-ui theme tokens. See the [Artboard Inspector](../../../../../packages/builtin-tool-artboard/src/client/Inspector/index.tsx) for a chip that shares the chat typography.

- Components come from `@lobehub/ui` (`Block`, `Text`, `Flexbox`, `Highlighter`, `Alert`, `Tooltip`, `Skeleton`), not raw `antd`. Modals come from `@lobehub/ui/base-ui` (`createModal`, `useModalContext`, `confirmModal`) — see the **modal** skill.
- `<Text type='secondary'>` is lighter than `colorTextSecondary`. For that exact shade use `color: cssVar.colorTextSecondary` in `stylex.create`.

## Stay single-layer — don't nest filled cards

The framework already wraps every Render / Intervention in a tool card, so that card **is** your surface. A Render that opens with its own `backgroundColor: cssVar.colorFillQuaternary` container is already one card deep; put another filled box inside it (`colorBgContainer` / `colorFillTertiary`) and you get the card-in-card look that reads as "complex" — two or three stacked fills for what is really a flat list of fields.

- **The outermost wrapper carries no fill.** Use a flat container with only `padding-block: 4px` for breathing room; let the tool card provide the card. (See `Agent/index.tsx`'s `container`.)
- **At most one filled box, and only to delineate real content** — a Markdown preview, a diff, a code/result block. Labels, key–value fields, question/answer text, chips: render flat on the surface, separated by spacing or a hairline divider (`height: 1, backgroundColor: cssVar.colorFillSecondary`), not by wrapping each in its own box.
- **A box on a flat surface needs a visible fill.** Once the outer fill is gone, an inner `colorBgContainer` box can vanish against the tool card (same color). Use `colorFillTertiary` for the one content box so it still reads as delineated.
- Don't wrap a single value in a box just to give it padding — that's the redundant-nesting smell (a `detailCard` around a `value` box around one string).

```tsx
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';

const styles = stylex.create({
  container: { paddingBlock: 4 },
  previewBox: { backgroundColor: cssVar.colorFillTertiary },
});

export const Preview = ({ content }: { content: string }) => (
  <div {...stylex.props(styles.container)}>
    <pre {...stylex.props(styles.previewBox)}>{content}</pre>
  </div>
);
```

For the common "icon + file/title header" shape, reuse a shared Inspector factory from `@lobechat/shared-tool-ui/inspectors` (`createReadLocalFileInspector`, `createGrepContentInspector`, `createGlobLocalFilesInspector`, `createWriteLocalFileInspector`, `createRunCommandInspector`, …) instead of rebuilding the header — this is what CC `Read` / `Grep` / `Glob` / `Write` / `Bash` reuse (see `packages/builtin-tool-claude-code/src/client/Inspector/index.ts`). There's no equivalent shared component for the content box itself — `Write` / `WebSearch` / `WebFetch` each render their own single `Highlighter`/`Markdown` block following the single-layer rules above.

The exception is a deliberate **panel** pattern — an `<Block variant="outlined">` with a header bar + list rows (CC `TodoWrite` / `Task`). There the single outlined block is the panel and the header fill is a header bar, not a nested card. One structured panel is fine; stacked decorative fills are not.
