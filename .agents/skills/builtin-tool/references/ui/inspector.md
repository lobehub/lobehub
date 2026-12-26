# Inspector — Title Row (required)

**Lifecycle:** Inspector renders for **every phase** of a tool call: while args are streaming in, while the executor is running, and after results come back. It's the only surface that's always visible.

**Goal:** keep it to a single line. Show what's happening with as much context as is currently available.

## Props (`BuiltinInspectorProps<Args, State>`)

```ts
interface BuiltinInspectorProps<Arguments = any, State = any> {
  apiName: string;
  args: Arguments; // final args (only after the assistant stops streaming)
  identifier: string;
  isArgumentsStreaming?: boolean; // args still arriving
  isLoading?: boolean; // args complete, executor running
  partialArgs?: Arguments; // partial JSON during streaming
  pluginState?: State; // executor's `state` after success
  result?: { content: string | null; error?: any };
}
```

## State machine

| Phase                               | What's available                                           | What to show                                                |
| ----------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------- |
| Args streaming, no useful field yet | `isArgumentsStreaming === true`, `partialArgs.X` undefined | `title` only, `active`                                      |
| Args streaming, key field arrived   | `partialArgs.X` populated                                  | `title` + `subject`, `active`                               |
| Args complete, executor running     | `args` populated, `isLoading === true`                     | Same as above                                               |
| Result arrived                      | `pluginState` populated, `isLoading === false`             | `title` + `subject` + `meta` (count, line range, exit code) |

## Canonical example — Search

`packages/builtin-tool-web-browsing/src/client/Inspector/Search/index.tsx`:

```tsx
'use client';

import { InspectorRow } from '@lobechat/shared-tool-ui/components';
import type { BuiltinInspectorProps, SearchQuery, UniformSearchResponse } from '@lobechat/types';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

export const SearchInspector = memo<BuiltinInspectorProps<SearchQuery, UniformSearchResponse>>(
  ({ args, partialArgs, isArgumentsStreaming, isLoading, pluginState }) => {
    const { t } = useTranslation('plugin');

    const query = args?.query || partialArgs?.query || '';
    // The read path drops the hit list and pins its size as `resultCount`; the
    // array is only here for a payload stored before that.
    const resultCount = pluginState?.resultCount ?? pluginState?.results?.length ?? 0;
    const hasSettled = !!pluginState?.results || typeof pluginState?.resultCount === 'number';

    const active = isArgumentsStreaming || isLoading;

    return (
      <InspectorRow
        active={active}
        subject={query}
        title={t('builtins.lobe-web-browsing.apiName.search')}
        meta={
          !active &&
          hasSettled &&
          (resultCount > 0
            ? t('builtins.inspector.results', { count: resultCount })
            : t('builtins.lobe-web-browsing.inspector.noResults'))
        }
      />
    );
  },
);

SearchInspector.displayName = 'SearchInspector';

export default SearchInspector;
```

## One layout: action, subject, figures

Every Inspector renders through `InspectorRow` from `@lobechat/shared-tool-ui/components`. The collapsed row (`ToolTitle.tsx`) uses it too, so expanding a call does not restyle its title.

```text
Read file  src/index.ts  L1-40
└ title    └ subject     └ meta
```

| Slot              | Holds                                                             | Looks like                          |
| ----------------- | ----------------------------------------------------------------- | ----------------------------------- |
| `title`           | The action as a plain phrase, no trailing colon                   | Secondary text                      |
| `subject`         | The one thing it is applied to: a name, a path, a query           | Primary text, ellipsized            |
| `meta`            | Figures worth reading at a glance: `12 rows`, `+3 -1`, `L1-40`    | 12px tertiary, tabular              |
| `to`              | The destination of a rename, move, copy or hand-over              | `subject → to`                      |
| `icon`            | A brand mark or avatar that says _whose_ action it is             | Before the title                    |
| `subjectIcon`     | The subject's own mark (an agent's avatar, a skill's icon)        | Before the subject                  |
| `error`           | A failure the status icon cannot know: a command that ran, exit 1 | Error color, the only color allowed |
| `active`, `muted` | Still running / never ran to an end                               | Shimmering title / the row recedes  |

- Hierarchy comes from text color alone. No chips, borders, fills, underlines, colons, brackets, `·` or `|` between slots.
- One subject per row. A second facet is either a figure (`meta`) or belongs in the Render.
- `code` only when the subject is code: a command, a pattern, an identifier. Names, paths and queries stay in the UI font.
- No decorative icon for the action itself: the row already starts with a status icon.
- Never show a raw entity id. Resolve the name; while it is unknown, show the title alone.

## Inspector rules

- Set `active` whenever `isArgumentsStreaming || isLoading`.
- Always pass the i18n title so the row is non-empty during the earliest streaming phase.
- Read both `args?.X` and `partialArgs?.X` together — `args` is final, `partialArgs` is in-stream.
- Add `pluginState`-derived figures only **after** loading finishes — a count or "No results" should not appear while still searching. Counts take a unit (`t('builtins.inspector.results', { count })`).
- **Switch copy by phase.** If the verb implies an ongoing action ("Creating", "Searching", "Listing"), define `<api>.loading` and `<api>.completed` keys and select via `isArgumentsStreaming || isLoading ? loadingKey : completedKey`. Inspector rows persist in chat history — leaving "Creating task" frozen on a finished call reads as if the tool is still running. Read-only labels that are already noun-form ("View task") can keep a single key. See `CallSubAgentInspector` for the canonical two-key pattern.
- Check the row beside the others in the dev panel: Render Gallery → All inspectors, in all four phases.

## Inspector registry — `client/Inspector/index.ts`

```ts
import type { BuiltinInspector } from '@lobechat/types';

import { TaskApiName } from '../../types';
import { CreateTaskInspector } from './CreateTask';
import { ListTasksInspector } from './ListTasks';
/* … */

export const TaskInspectors: Record<string, BuiltinInspector> = {
  [TaskApiName.createTask]: CreateTaskInspector as BuiltinInspector,
  [TaskApiName.listTasks]: ListTasksInspector as BuiltinInspector,
  /* one entry per ApiName */
};

export { CreateTaskInspector } from './CreateTask';
export { ListTasksInspector } from './ListTasks';
/* re-export each */
```
