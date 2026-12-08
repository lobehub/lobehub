# AnySearch integration

This document describes the LobeHub integration points for AnySearch and the maintenance contract
between LobeHub's provider-neutral web tools and AnySearch-specific capabilities.

## Architecture

The integration deliberately uses LobeHub's existing web-search abstractions:

- `SEARCH_PROVIDERS=anysearch` selects the native AnySearch implementation in
  `apps/server/src/services/search/impls/anysearch/`.
- `CRAWLER_IMPLS=anysearch` selects AnySearch Extract in
  `packages/web-crawler/src/crawImpl/anysearch.ts`.
- Advanced AnySearch capabilities that do not fit LobeHub's provider-neutral search request schema
  are available through AnySearch's remote MCP endpoint, `https://api.anysearch.com/mcp`.

This keeps ordinary Web Search and page reading provider-neutral while still exposing the complete
AnySearch capability set through LobeHub's Connector/MCP framework.

## Authentication

`ANYSEARCH_API_KEY` is optional for both native search and Extract. When it is unset or blank, the
native implementations omit the `Authorization` header and use AnySearch anonymous access. When it
is configured, requests send `Authorization: Bearer <key>`.

Do not log the key or upstream response bodies that may contain sensitive diagnostics. MCP
credentials should be stored in LobeHub Connector authentication settings rather than committed to
shared configuration.

## Native general search

The native provider calls:

```text
POST https://api.anysearch.com/v1/search
```

with `query` and `max_results`. AnySearch chooses the backing search source, so
`useAutoSearchEngineSelection` is enabled and LobeHub `searchEngines` restrictions are intentionally
not forwarded.

AnySearch results are projected into `UniformSearchResult`. LobeHub's native search result contract
requires a citeable URL, so structured AnySearch results without an absolute HTTP(S) URL are omitted
from this provider-neutral path. Their advanced structured form remains available through the MCP
tools.

## Native Extract

The crawler calls:

```text
POST https://api.anysearch.com/v1/extract
```

with the target URL. The cleaned page content, title, and canonical response URL are mapped into
`CrawlSuccessResult`, allowing the existing single-page and multi-page crawl flows to use AnySearch
without a provider-specific UI.

Existing crawler timeout, retry, HTTP-status, and dead-link semantics remain in effect.

## Vertical and parallel search

LobeHub's native `SearchParams` currently models categories, engines, and time range. It does not
have provider-neutral fields for AnySearch domain/sub-domain schemas or a multi-query batch request.
Adding those fields only for one provider would leak provider-specific semantics into the shared
Web Search contract.

LobeHub already supports remote Streamable HTTP MCP servers, so the official AnySearch MCP endpoint
is the integration path for capabilities that do not fit the native contract:

- domain and sub-domain discovery;
- vertical / parameterized search;
- parallel batch search for one to five queries;
- Extract.

The user-facing Web Search documentation contains the connection endpoint and configuration
guidance. This split should be revisited if LobeHub later adds provider-neutral vertical-search or
batch-search fields.

## Validation

Run the provider tests from the repository root:

```sh
pnpm exec vitest run --silent='passed-only' \
  apps/server/src/services/search/impls/anysearch/index.test.ts \
  apps/server/src/services/search/index.test.ts
```

Run crawler tests from its owning package:

```sh
cd packages/web-crawler
pnpm exec vitest run --silent='passed-only' src/crawImpl/__tests__/anysearch.test.ts
```

Also run the repository check/type/lint gates for the changed files before merging.

## Maintenance checklist

When AnySearch changes its API:

1. Verify the `/v1/search` and `/v1/extract` request and response envelopes.
2. Preserve anonymous behavior by omitting `Authorization` when no key is configured.
3. Keep native search output compatible with `UniformSearchResponse`.
4. Keep Extract output compatible with `CrawlSuccessResult` and existing retry semantics.
5. Re-check the MCP endpoint and exposed advanced tools before changing the documentation.
6. Update focused regression tests together with implementation changes.

## Upstream compatibility audit (2026-12-08)

- Initial isolated port compared original PR commit `7374958acf3dd61e718aab12218691d1ff7f1f66` with upstream `canary` at `3bf8d0916cfbccd1159d287ee7996aaba30fc757`. Upstream had rewritten the September ancestry. Three conflicts (server crawler enum and EN/ZH provider tables) were resolved without dropping the new `deepseek` support.
- Initial sparse-worktree verification (before replacing September dependencies): AnySearch Search 8/8, Extract 7/7, `SearchService` 48/48, crawler regressions 43/43; 106/106 tests passed using a temporary local Vitest alias. This is historical exploratory evidence, not the final dependency gate.
- Full checkout and dependency installation: 28,314 tracked files; `corepack pnpm install --ignore-scripts --no-prefer-offline --no-prefer-frozen-lockfile` completed using pnpm 12.4.1. The repository deliberately sets `lockfile: false`; dependency resolution is therefore a dated snapshot, not a frozen lockfile. Third-party install scripts were not executed.
- Verification with current dependencies (Vitest 5.1.2): native AnySearch search and `SearchService` plus router tests **63/63 PASS** (three files); Extract and crawler regressions **50/50 PASS** (three files), for **113/113 PASS** across six files.
- Whole-repository typecheck `pnpm exec tsrs --noEmit -p tsconfig.type-check.json --checkers 4`: PASS (exit 0). Root TypeScript lint `pnpm run lint:ts`: PASS, 0 errors and 323 warnings across 15,564 files. Separate lint of changed web-crawler code: 0 warnings, 0 errors. Source/development-document Prettier checks and `git diff --check` passed. Existing MDX table formatting was preserved to avoid unrelated mass reformatting.
- Live anonymous API smoke: `POST /v1/search` returned HTTP 200 / business code 0 / two results; `POST /v1/extract` returned HTTP 200 / business code 0 / nonempty content. No paid API key or user data was used.
- The isolated PR commit was rebased onto upstream `canary` `ab1e224395e4d346ec26fc893661318aee5f1783` after validation; intervening upstream changes from `d9027c75ee04e3f06218a709249eb2e6df244200` did not touch the search/crawler/documentation paths in this integration. The original fork PR branch was still at `7374958acf3dd61e718aab12218691d1ff7f1f66` when audited.
- Remaining external acceptance: real LobeHub application UI/product acceptance has not been demonstrated in this environment, and remote GitHub Actions / Vercel authorization and maintainer review must be checked after publishing. Local tests do not imply those remote checks pass.
- Published the verified integration to the existing fork branch `feat/anysearch-integration` for [lobehub/lobehub#19889](https://github.com/lobehub/lobehub/pull/19889), using an exact-SHA `--force-with-lease` guard. Preserved the original September commit on the remote branch `backup/anysearch-pre-update-20261208`. GitHub confirmed `mergeable: true` and 14 changed files; merge status was `unstable` because seven new GitHub Actions workflows were `action_required` (Test CI and E2E CI reported zero executed jobs), while Vercel awaited LobeHub OSS authorization. Maintainer approval, remote CI execution, and real-product acceptance remain external outstanding steps. The maintainer request and validation evidence were posted in [PR comment 7517314830](https://github.com/lobehub/lobehub/pull/19889#issuecomment-7517314830).
