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

Use [react](../../../react/SKILL.md#styling) for the SPA styling rules. New tool surfaces use StyleX with lobe-ui theme tokens. See the [Artboard Inspector](../../../../../packages/builtin-tool-artboard/src/client/Inspector/index.tsx) for a row that shares the chat typography.

- The surface and its parts come from `ToolResult` (below). Everything else comes from `@lobehub/ui` (`Text`, `Flexbox`, `Tag`, `Tooltip`, `Skeleton`), not raw `antd`. Modals come from `@lobehub/ui/base-ui` (`createModal`, `useModalContext`, `confirmModal`) — see the **modal** skill.
- `<Text type='secondary'>` is lighter than `colorTextSecondary`. For that exact shade use `color: cssVar.colorTextSecondary` in `stylex.create`.

## One surface: `ToolResult`

An expanded call is one outlined panel, whatever the tool. It comes from `@lobechat/shared-tool-ui/tool-result`; Render, Streaming and Placeholder files fill it and draw no box of their own.

```tsx
<ToolResult>
  <ToolResultCode language={'sh'}>{command}</ToolResultCode>
  <ToolResultOutput>{stdout}</ToolResultOutput>
</ToolResult>
```

**The rules**

1. **The title row is the title.** The panel has no header. Do not repeat the action, the file name, the query, the current step or the count: `InspectorRow` right above says them. Success is the tick there, so no "Sent" or "Done" line. If nothing is left to show, return `null`.
2. **One outline, no fill, no box inside.** Parts are sections split by a hairline, which the panel draws. No grey block for output, no colored stripe, no card in a card.
3. **Everything starts on the same line.** Section padding is 8 / 12 px. Never indent a panel to set it apart.
4. **Three text levels.** Content in the chat font, labels and figures at 12px `colorTextTertiary`, code and terminal output at 12px in the code font.
5. **Color is a state, on an icon.** Green, blue and red belong to status icons, diffs and stderr of a failed command. Not to titles or borders.
6. **Long content scrolls at 240px** inside its section, and a faded edge says there is more. A long plan opens at its current step. Give a part that sits above others a lower limit (a system prompt above the tools: 160px). Text that grows past its limit while it is written takes `follow`. Pass `maxHeight={false}` only when the content scrolls by itself.
7. **Every word is translated, every id has a name.** Labels go through `t()`; say "From … To …" in words, an arrow alone is a riddle. Show an agent, a task or a connector by avatar and name; a raw id is never content.

**What goes in**

| Content                                    | Component                              |
| ------------------------------------------ | -------------------------------------- |
| Command, code, query, JSON                 | `ToolResultCode`                       |
| What a program printed                     | `ToolResultOutput` (`error` on stderr) |
| Instruction, reply, page, document         | `ToolResultText`                       |
| Change to a file or a prompt               | `ToolResultDiff`                       |
| Files, agents, pages, tasks                | `ToolResultList` + `ToolResultRow`     |
| Models, or what one model takes            | `ModelList`, `ModelParameters`         |
| Rows on their way                          | `ToolResultLoadingRows`                |
| Plan and progress                          | `ToolResultSteps`                      |
| Short label and value pairs                | `ToolResultFields`                     |
| Waiting for someone, refused, failed       | `ToolResultStatus`                     |
| A command that printed nothing             | `ToolResultNoOutput`                   |
| Nothing came back                          | `ToolResultEmpty`: one line, no icon   |
| Pictures                                   | `ToolResultImages`, without a panel    |
| Anything else (a table, a player, a chart) | `ToolResultSection`                    |

**Rows.** A row is one thing: its icon or avatar, its name, one line about it, one figure at the end.

- It leads somewhere: `linkProps` for an address, `onClick` for a page of the app. A mark for where the click leads (an arrow, a side panel) is `trailingIcon`, and clicking it opens the row. A control of its own goes in `actions` and does not trigger the row.
- It holds more than a line: pass `detail`, and it unfolds. Give the list `maxHeight={TOOL_RESULT_FOLD_MAX_HEIGHT}`. Open it from the start (`defaultOpen`) when there is only one.
- It failed while the others did not: pass the reason as `error`. It takes the place of the description and is never cut.

A section takes a `label` only when the content does not tell what it is (instruction next to reply), and an `action` for a control that belongs to it.

**Failures.** A call that errored never reaches the Render: the framework shows why it failed, then the arguments (`shouldShowCustomToolRender` lists the exceptions). A command that ran and exited non-zero is a result, so its Render shows the stderr once.

`packages/builtin-tools/src/renderSurface.test.ts` fails when a Render, Streaming or Placeholder file draws its own box.

For the common "icon + file/title header" shape, reuse a shared Inspector factory from `@lobechat/shared-tool-ui/inspectors` (`createReadLocalFileInspector`, `createGrepContentInspector`, `createGlobLocalFilesInspector`, `createWriteLocalFileInspector`, `createRunCommandInspector`, …) instead of rebuilding the header — this is what CC `Read` / `Grep` / `Glob` / `Write` / `Bash` reuse (see `packages/builtin-tool-claude-code/src/client/Inspector/index.ts`). The content below it comes from `ToolResult`.
