# Changelog

All notable changes to `@lobehub/sdk`. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/).

Each release sorts its entries into `### Breaking`, `### Added`, `### Changed` and `### Fixed`. A `Breaking` entry needs a major bump and an `Added` one at least a minor bump; the release workflow refuses to publish a version whose bump is smaller than its section requires (see "Releasing" in the README).

## \[2.0.0] - 2026-12-16

Rolls up every SDK change shipped to the `canary` dist-tag since 1.1.0. The REST surface grows from 188 to 476 operations; the only removal is the experience memory layer, which the server stopped serving, and that removal is what makes this a major release.

### Breaking

- The `experiences` memory category is gone: `memories.listCategory` / `memories.deleteEntry` no longer accept `category: 'experiences'`, the `experiences` arrays and counts are no longer in memory responses, and the `MemoryExperience` type is removed. The server already rejects the category, so code still sending it fails today on 1.1.0 too; on 2.0.0 it fails at compile time instead.

### Added

- `lobehub.runs`: agent runs started in the background — `create`, `get`, `cancel`, queued messages, interventions, `submitToolResults` and `replaceContext` — plus `runs.stream(id)` (typed `RunEvent`s that replay from the first event and reconnect with `Last-Event-ID`), `runs.createAndStream(body)` and `runs.wait(id)`. `RunsResource`, `RunStream` and their option types are exported.
- New resources: `workspaces`, `collaborators`, `transferRequests`, `shareLinks`, `projects`, `widgets`, `dashboards`, `artifacts`, `notebooks`, `devices`, `sandboxes`, `bots`, `connectors`, `skills`, `tools`, `taskTemplates`, `agent`, `agentLabels`, `sessionGroups`, `oauthApps`, `trash`, `exports` and `imports`.
- Settings and profile: `users.getSettings`, `users.updateSettings`, `users.updateProfile`; model and provider management (`models.batch`, `models.reorder`, `models.getReasoningConfig` / `updateReasoningConfig`, `providers.check`, `providers.listRemoteModels`, `providers.updateConfig`, `providers.reorder`).
- Documents: versions (`listVersions`, `getVersion`, `saveVersion`, `restoreVersion`, `compareVersions`), comments, sharing, `move`, `getBreadcrumb`, batch create / delete, and Lexical `editorData` on read and write.
- Conversations, retrieval and memory: `topics.search` / `fork` / `branch` / `clone` / `share` / `export` / `import` / `getTranscript` and threads; `messages.search` / `update` / `addFiles`; `files.search` / `embed` / `retryParse`; `knowledgeBases.search`; `memories.search`, extraction, and create / update for identities, preferences, contexts and activities.
- Agents: labels, pinning, visibility, transfer, `getBySlug`, and attaching files and knowledge bases.
- Tasks and goals: subtasks, dependencies, comments, checkpoints, reviews, verify config, pinned documents and archiving; the goal graph (nodes, edges), metric criteria, decisions, clarifications and events.
- MCP servers: `listTools`, `callTool`, `listPrompts`, `listResources`.
- Generations: `stream: true` on text and object generations, image parts in their messages, `reasoningEffort` on object generations, and token usage (including cached input tokens) in their results.

### Changed

- Stricter request validation the server already enforced: notification ids and the `cursor` of `notifications.list` must be UUIDs (and `notifications.markRead` takes at most 100 ids); a document `title` is capped at 1000 characters and `fileType` at 255.
- Error responses may carry the new `approval_required` and `feature_unavailable` codes.

### Fixed

- A streaming response stays abortable after its `Request` is garbage-collected, so aborting a long `responses.stream` / `runs.stream` always ends the body.

## \[1.1.0] - 2026-11-17

First semver release. Versions before it were published as `1.0.<UTC timestamp>` on every push.

### Added

- `createLobeHub({ workspaceId })` sends `X-Workspace-Id` on every request; a per-call header still overrides it.
- `timeout` (default 10 minutes, until the response headers) and `maxRetries` (default 2) on the client and on every call. Retries back off exponentially on 408, 429, 5xx and network errors, honor `Retry-After`, and only resend idempotent methods (`GET`, `HEAD`, `OPTIONS`, `PUT`, `DELETE`) or a `POST` that carries an `Idempotency-Key` (whose in-flight 409 `idempotency_conflict` is waited out too).
- `idempotencyKey` call option, sent as the `Idempotency-Key` header.
- Typed errors: `LobeHubAPIError` (`status`, `code`, `requestId`, `details`, `headers`, `body`), `LobeHubConnectionError` and `LobeHubTimeoutError`.
- `createLobeHub({ throwOnError: true })` makes every method reject with `LobeHubAPIError` and types `data` as always present.
- `lobehub.paginate(method, options)`: an async iterator over every item of a cursor-paginated list (`hasMore` / `nextCursor`).
- `lobehub.responses.stream(body)`: typed OpenResponses server-sent events (`ResponseStreamEvent`) as an `AsyncIterable`, plus `finalResponse()` and `abort()`.
- `lobehub.files.upload(source, options)` for a `File`, `Blob`, `Buffer` / `Uint8Array` / `ArrayBuffer`, or a local file path.
- Generated types for every streaming event (`ResponseCreatedEvent`, `ResponseOutputTextDeltaEvent`, …) and the `X-Workspace-Id` / `Idempotency-Key` headers on each operation.
- Each method's JSDoc lists the API key scopes it needs.

### Changed

- An error answer now comes back as a `LobeHubAPIError` instance instead of the plain JSON body. It still carries the body's fields (`success`, `code`, `message`, `details`, `requestId`, `timestamp`, `error`), so code reading them is unaffected; code that compared the error with `toEqual` against a plain object, or serialized it, sees an `Error` now.
- Idempotent requests are retried twice by default; pass `maxRetries: 0` for the previous behavior.
- Method names now come from the spec's `operationId`s (`agents.list`, `files.uploadBatch`, …) instead of a naming table in the generator config. Every method and type name is unchanged.
