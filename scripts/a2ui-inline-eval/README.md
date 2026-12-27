# Inline A2UI eval

Runs `cases.json` through `lh generate text` with the system prompt the inline visuals path builds (activator, Artifacts skill description, `<inline_visuals>`), then checks the `a2ui` fenced blocks in each answer.

```bash
bun scripts/a2ui-inline-eval/run.ts --rev <git rev>   # baseline prompt from that commit
bun scripts/a2ui-inline-eval/run.ts                    # prompt in the working tree
bun scripts/a2ui-inline-eval/analyze.ts node_modules/.cache/a2ui-inline-eval/<rev or WORKTREE>
```

`lh generate text` has no tools, so routing cases only show whether the answer draws an `a2ui` block or reaches for HTML or an Artifact. Answers are cached per file: delete one to rerun it.

Kinds: `visual` (the 8 cases of the first eval), `text` (should not draw), `place`, `form`, `routing` ("visualize / generative UI" wording), `card` and `floor`.
