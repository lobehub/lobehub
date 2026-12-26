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

## Upstream compatibility audit (2026-12-14)

- Refreshed the existing PR from `43fed2efad4bc708364dd237f755308457aa9d43` onto upstream `canary` `9ae1a7e078b0ba09fb796e112041b49916ac4d8e` (381 intervening commits since the previous patch base). The complete Git path intersection was empty, `git merge-tree --write-tree` succeeded, and the rebase required no conflict resolution. `git range-diff` reported an equivalent patch (`2122ebee79cc9f9e718e641c305ffd38cdd7ca63` before this documentation update; 14 files, 676 insertions, 19 deletions). A backup of the preceding PR head is preserved locally and on the fork as `backup/anysearch-pre-update-20261214`.
- GitHub's normalized PR metadata initially reported `mergeable: false`, whereas the raw REST response reported `mergeable: true` / `unstable` with the previous base SHA. The latest `canary` ref was independently verified via GitHub and Git; the local merge simulation found no conflict. The reason for the normalized response discrepancy was not established.
- Initial dependency resolution failed on registry availability for `ox@0.16.4`. Subsequent `pnpm exec` commands unexpectedly triggered workspace installation; those four jobs were stopped before validation. A single controlled `corepack pnpm install --ignore-scripts --no-prefer-offline --no-prefer-frozen-lockfile` then completed with pnpm 12.4.1. Tests used the installed binaries directly rather than invoking implicit installation.
- Regression validation (Vitest 5.1.2): **178/178 PASS** across 11 files — server provider/service/router 63/63; Extract, DeepSeek and crawler 36/36; URL rules, URL preflight, error normalization, response parsing and timeout tests 79/79. Whole-repository `tsrs --noEmit -p tsconfig.type-check.json --checkers 4`, root oxlint (326 warnings, zero errors), changed crawler oxlint (zero warnings/errors), and `git diff --check` all exited 0.
- Live anonymous `POST /v1/search` and `POST /v1/extract` both returned HTTP 200, business code 0, and nonempty results/content. No credentials or paid APIs were used. This is a direct API smoke test, not a new real-product UI acceptance run.
- Independent light review: GO for publishing the equivalent rebased patch only, with no identified rebase regression. Existing P1 error-message sanitization hardening remains open before final merge; existing P2 defensive response-shape validation is non-blocking for this rebase. No additional product behavior was changed in this refresh. Remote CI execution, Vercel authorization, maintainer review and real-product acceptance are still distinct from these local checks.
- During validation, `canary` advanced to `0d849bb1f4fb14145b464428ffde1fd9e60f17e8` (agent mailbox CLI changes only). The full path intersection with the integration remained empty and a fresh `git merge-tree --write-tree` against that head succeeded. The validated base was retained instead of rewriting the tested source for an unrelated moving upstream; the latest base itself was not subjected to another full test run.
