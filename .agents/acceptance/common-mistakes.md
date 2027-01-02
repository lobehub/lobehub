# LobeHub Acceptance Mistakes

Project-specific mistakes only. Read this with the acceptance skill's generic
`references/common-mistakes.md`; stable ids use the `L-` prefix so they cannot be
confused with the generic `M` catalogue. The generic file's "How this file is
injected" applies here unchanged: **read the Checklist in full** once the target
is known and again before marking any case `pass`; pull an **entry by id** only
when its line applies (`rg -n '^### L-' <file>`, then `sed -n`).

Only judgment rules live here. Every entry carries `since` and `holds-while` —
the mechanism it depends on. When that mechanism moves into a script default or
an ingest check, the entry is deleted the same day (admission and exit rules:
[PROCESS.md](./PROCESS.md) Step 0). Rules an agent skips under pressure are in
PROCESS.md, not here. Incident narratives, feature-spec facts, and retired
entries live in [the field notes](./references/common-mistakes-field-notes.md).

Categories and id prefixes: `L-E*` evidence and publication, `L-D*` product and
interaction contracts, `L-S*` environment safety. Append inside the category with
the next free number of that prefix.

## Checklist

**Evidence and publication**

- **L-E1** A replacing check declares `supersedes`; a visible-UI check passes only on opened visual evidence asserting the full spatial outcome, overlap included.
- **L-E2** A passing layout screenshot shows the settled real transition — never a DOM under a synthetic transform.
- **L-E3** An authoring flow is proven end to end: entry, completed input and preview, the created item in its pre-verification state.
- **L-E4** Verify in the requested product container, on both sides of every behavior-changing threshold; a harness is supporting evidence only. Representative fixture data is skill M31.
- **L-E5** Every criterion maps to its verifier, its own inspectable evidence, and a verdict — never an aggregate "all passed".
- **L-E6** When the Task requires a durable document, create and pin the real artifact; evidence explains a verdict, it is not the deliverable.
- **L-E9** Check the acceptance's status before ingest; new scoped work on an accepted acceptance goes to a new subject.
- **L-E10** After any Agent assignment or Task edit, verify the persisted provider/model and the first completed message's metadata before judging quality.
- **L-E13** Uncommitted work on a branch that owns a PR: decide provenance explicitly (open the real PR, or say in `report.md` there is none) and re-read `branch`/`commit` at publish time.
- **L-E14** After an insertion affordance, continue the user's action in the same case and assert node order in persisted `editor_data`; send the payload through the same entry point.
- **L-E15** A conversation-branch regression is verified by sending the next message through the real composer: DB row, parent on the active spine, render before and after cold reload.
- **L-E16** Streaming is proven by timestamped intermediate samples and a GIF whose frames progress — a terminal reply after exit proves persistence only.
- **L-E17** Direct-mention routing is verified with a real tool call and the full persisted tree; no owner assistant, `callAgent`, or synthetic target-user row.
- **L-E19** Markdown evidence: one paragraph per physical line; newline only where it is content.
- **L-E20** Build fixtures through the same composition the product uses; compare an entity page against a canary-created sibling before publishing it as evidence.
- **L-E21** Evidence for "A is unaffected by B" must be able to tell A from B: distinct content and the target echoed in the request line.
- **L-E21** Publish against production even when the subject exists only locally; a local ingest may supplement, never replace.
- **L-E22** `requiredEvidence: text` is satisfied only by `.txt`/`.json`-style files; an `.md` file ingests as `markdown` and leaves the check `uncertain`.
- **L-E23** Published evidence never shows a real person's private content (photos, faces, personal messages); rebuild the case on placeholder fixtures instead of the user's real page.
- **L-E24** Bug fixes, UX/interaction fixes, and perf/Web Vitals improvements on existing UI require real pre-change (`canary`) vs delivered-branch before/after evidence (`comparison` pairs for visual/interaction deltas plus native `metric-comparison` for CLS/LCP/request counts), never after-only captures.
- **L-E24** Any acceptance case covering changes to existing user-visible UI requires a real `before` (`canary`) / `after` (delivered branch) `comparison` pair against the same view and fixture, gated by a measured version signal; `acceptance-checker` must reject after-only plans and reports.
- **L-E25** Flicker, animation, hover-transition, or sub-second timing-window UI checks require 30fps+ video evidence (`agent-browser record start <path.mp4> --fps 30 --cursor`) with timeline `chapters` (and a before/after video `comparison` pair when changing existing UI), never static screenshots or synthetic pulse workarounds; `acceptance-checker` must reject screenshot-only plans and reports for temporal UI claims.

**Product and interaction contracts**

- **L-D6** Master-detail scroll ownership is asserted with DOM measurements (bounded frame, independent regions), not only visually.
- **L-D7** Verify the deepest route of every section; a route-driven Segmented's active segment is inert, so deep routes need their own ancestor affordance.
- **L-D11** A data-height popover is measured with its trigger at the bottom of the list: `rect.bottom` vs `innerHeight`, non-negative overflow is a defect.
- **L-D12** Every menu entry you add is clicked and its effect asserted; "menu closed, nothing happened" is the failure signature.

**Environment safety**

- **L-S1** Prove the ingest target from effective CLI settings or an environment-distinguishing probe, never from `lh whoami` alone.
- **L-S2** Green Vite/Vitest/lint/tsc is not boot insurance: boot the real surface and read `agent-browser console` on an ErrorBoundary.
- **L-S3** Fetch `origin canary`, record the SHA, and confirm it is an ancestor of the branch before starting the evidence environment.
- **L-S5** Before driving CDP 9222 or a pool port, prove who owns it: Electron `Browser` string on `/json/version`, a LobeHub renderer marker, and _your_ worktree's absolute source path.
- **L-S7** Before capturing evidence for a dependency or module-graph change, prove the served bundle carries it, or restart Vite; compare the running port with `test-env.sh`'s resolved `PORT`.
- **L-S8** A first-boot renderer `Cannot access 'X' before initialization` is reloaded once and re-probed before it is attributed to the change.
- **L-S9** After `migrate`, assert the tables exist; on the shared Postgres, never reset — create a per-run database and export `DATABASE_URL`.
- **L-S14** An image property (alpha, aspect, no text) is asserted from the decoded bytes, never from the prompt that asked for it.
- **L-S16** Every long-run health probe has connect and total timeouts; a listening socket is not health.
- **L-S17** Empty reads plus failing writes: check `select id from users` in the DB the running server uses before debugging the feature.
- **L-S19** `plan[]` holds only what the user accepts or rejects, each id fulfilled by a case; a clean ingest prints `plan: N item(s)` with nothing after it.
- **L-S20** Read the managed containers' host ports from `docker ps` and pass `DB_PORT`/`REDIS_PORT` to every `init-dev-env.sh` subcommand; `auth_failed` on migrate is a port mismatch.
- **L-S21** In a worktree, invoke scripts by absolute path and prove the SPA's identity (Vite pid cwd, changed module from the Vite origin) before trusting any gate or evidence.
- **L-S22** A per-account cap that a round consumes (artifact deployments) is cleared for the account the surface actually authenticates as, and re-cleared between rounds.
- **L-S23** A hand-built `node_modules` symlink farm runs unit tests but cannot start the dev server; clone a working checkout's `node_modules` instead of a fresh install, which this lockfile-less repo resolves against a moving registry.
- **L-S24** Read the dev server's URL from its own log, and treat "ready" as any status but `000` — `/` answers `302` to `/signin` when signed out.
- **L-S25** `dev:static` 的 Electron 重启会清空 `dist/renderer`（renderer Vite dev server 启动即删 outDir）；`start`/`restart` 后必须重建 renderer 再驱动，否则页面只有 Internal Server Error。
- **L-S26** 根 `.env` 起不来时不修它：开一个没有 `.env` 的 worktree，先按 L-S23 装依赖、L-S20 取端口、L-S9 建 per-run 库，再 `setup-db` → `migrate` → `seed-user` → `dev`。
- **L-S27** A standalone `apps/cli` install relinks the shared `packages/*` it lists into its own store; before Web evidence in that worktree, rerun `pnpm install --force` at the root and restart the dev server.

## Entries

### L-E1 — Publishing a replacement as a second Acceptance row

`since 2026-07-24` · `holds-while: Acceptance does not fuzzy-match check titles`

**Trap:** a replacement check gets a new id without `supersedes`, or a visible UI
check passes from test output or computed styles alone.

**Rule:** declare the previous stable id in `supersedes`; give every user-visible
case opened visual evidence and assert the complete spatial outcome, overlap
included.

### L-E2 — Publishing synthetic displacement as passing layout evidence

`since 2026-07-24` · `holds-while: always`

**Trap:** a temporary transform isolates position syncing and the screenshot
ships with the panel visibly displaced; the numeric assertion passes while the
image depicts a broken product.

**Rule:** capture the settled result of a real layout transition. Synthetic
probes stay as supporting text; restore the DOM before any passing screenshot.

### L-E3 — Claiming an authoring flow from its entry point

`since 2026-07-24` · `holds-while: always`

**Trap:** an entry button plus source-level evidence is published as proof that
manual check creation works.

**Rule:** verify entry, completed input and preview, and the created item in its
editable pre-verification state, independent of unrelated rubric loading.

### L-E4 — Verifying the wrong container or scale boundary

`since 2026-07-24` · `holds-while: always`

**Trap:** behavior is proven in a standalone harness when the requested surface
is a Task drawer, or with a small fixture for behavior that changes at a
list-size threshold.

**Rule:** capture the requested container on both sides of every threshold.
Harnesses are supporting evidence only. Fixture counts, title lengths and state
mix follow skill M31.

### L-E5 — Replacing per-check evidence with a verification summary

`since 2026-07-30` · `holds-while: ingest accepts a pass/fail case with no evidence`

**Trap:** an aggregate checklist or transcript saying everything passed.

**Rule:** a readable overview plus inspectable detail evidence per criterion; map
every stable id to its verifier, evidence, and verdict.

### L-E6 — Treating Acceptance evidence as the requested product artifact

`since 2026-07-30` · `holds-while: always`

**Trap:** a generated document is uploaded only as evidence when the Task
requires a durable document deliverable.

**Rule:** create and pin the real artifact to the Task; attach separate evidence
proving its content and association.

### L-E9 — Appending a new delivery to a terminally accepted Acceptance

`since 2026-07-30` · `holds-while: ingest does not refuse a round on an accepted acceptance`

**Trap:** separately scoped work is published as a new round on an acceptance
whose delivery was already accepted, so the closed audit record no longer matches
what was decided.

**Rule:** inspect the acceptance status before ingest. New Task or subject for a
materially new delivery; reopen only on explicit user request.

### L-E10 — Judging agent quality without proving the runtime model

`since 2026-07-30` · `holds-while: always`

**Trap:** trusting the model shown before Agent assignment; assignment can
replace the Task provider or model, so the observed behavior belongs to a
fallback.

**Rule:** after every assignment or Task edit, verify the persisted
provider/model and the first completed assistant message metadata; attach the
runtime identity to the round.

### L-E13 — Publishing uncommitted work onto the branch's unrelated PR

`since 2026-08-10` · `holds-while: ingest resolves the PR from branch when pullRequest is absent OR null`

**Trap:** working-tree changes with no PR are ingested on a long-lived branch
that owns one; every round is stamped with that PR and re-ingesting reproduces
it.

**Rule:** decide provenance before publishing — commit and open the real PR, or
state in `report.md` that this round has no PR and any PR shown belongs to other
work. Re-read `branch` / `commit` at publish time; `report-init.sh` fills them
from whatever was checked out when it ran.

### L-E14 — Verifying an insertion affordance without the user's next action

`since 2026-08-10` · `holds-while: always`

**Trap:** a composer chip/mention/token is checked for presence, screenshotted,
and the sent payload is verified through a different, easier entry point. The
caret parked on the wrong side of the node sends the next keystroke to the wrong
place, and the entry point with the defect is never the one that sends.

**Rule:** continue the user's action in the same case — type after inserting —
and assert node order in the persisted `editor_data`. Send the payload through
the same entry point the case claims to verify.

### L-E15 — Treating historical branch rendering as proof that conversation continues

`since 2026-08-10` · `holds-while: always`

**Trap:** a recovered `taskCallback` card beside the active continuation is
called a verified message-loss fix without sending another user message.

**Rule:** continue from the fixture through the real composer; assert the new
user row in the DB, its parent on the active spine, its rendering before and
after a cold reload, and the assistant continuation when the environment allows.

### L-E16 — Treating a terminal reply as evidence of live streaming

`since 2026-08-10` · `holds-while: lh hetero exec runs Claude Code without --include-partial-messages`

**Trap:** a one-token marker recorded until process exit; the UI shows an empty
target-Agent shell for the whole run and acquires text only at reconciliation,
and the GIF of that shell is mistaken for streaming.

**Rule:** enable partial messages on the device/sandbox spawn path. Verify with a
multi-part response and timestamped DOM/store samples before any reload, then a
GIF whose frames visibly progress to the complete answer. Check persistence
separately, after the live assertion passed.

### L-E17 — Proving direct-mention routing with a text-only response

`since 2026-08-10` · `holds-while: always`

**Trap:** a leading single-Agent mention verified with plain text; tool-capable
runs add tool-call chunks and tool results that can inherit the owner Agent,
create a synthetic target-user envelope, or resume the owner afterwards.

**Rule:** exercise a deterministic real tool call through the same route and
assert the complete persisted tree — owner user, target assistant/tool call,
tool result, target final response — with no owner assistant, `callAgent`, or
synthetic target-user row.

### L-E19 — Hard-wrapping the prose inside a markdown evidence document

`since 2026-08-29` · `holds-while: the evidence renderer parses markdown in chat mode with remark-breaks`

**Trap:** a `markdown`/`text` artifact folded at \~80 columns; every newline
becomes `<br>` and paragraphs break mid-sentence next to a report body that
reflows.

**Rule:** one paragraph per physical line, blank line between blocks; spend a
newline only on list items, table rows, fenced code, and literal transcripts.
Never run a proseWrap formatter over `assets/`.

### L-E20 — Seeding an entity below its composing layer, then publishing its page as evidence

`since 2026-09-03` · `holds-while: goal/task services accept decomposed inputs without a server-side guard re-deriving the composed field`

**Trap:** a goal/task fixture created by calling the service or TRPC endpoint with
minimal fields skips the client-side composer (`buildGoalRequirement` folding
acceptance criteria into the requirement prose); the page renders the
under-composed data faithfully and the reviewer reads it as a regression in an
untouched block.

**Rule:** drive fixtures through the real creation surface or the same shaping
helpers the callers invoke; before publishing an entity page, compare its
populated fields against a canary-created sibling. Prefer a server-side guard so
no API caller can create the under-composed shape.

### L-E21 — Publishing locally because the subject exists only locally

`since 2026-09-03` · `holds-while: always`

**Trap:** the primary report is ingested into a local instance because its Task
or Topic is absent from production; the link dies with the environment.

**Rule:** create a production Task or Topic as the anchor and publish in a clean
environment against `app.lobehub.com`. A local ingest may supplement, never
replace.

### L-D6 — Giving a master-detail page ambiguous scroll ownership

`since 2026-07-30` · `holds-while: always`

**Trap:** long outline and detail content expand the document or share one outer
scroll container; headers disappear and intermediate flex sizing hides the
intended inner scrollbars.

**Rule:** bound the workspace, keep the frame overflow hidden, give navigation and
detail independent scroll regions, and verify ownership with DOM measurements as
well as screenshots.

### L-D7 — Passing a section on its index route only

`since 2026-08-07` · `holds-while: always`

**Trap:** a route-driven `Segmented` switches sibling sections perfectly, so the
index-route pass is taken as coverage; on a nested `:param` route the active
segment is still highlighted and dispatches nothing (`onChange` fires only on
change), so the way back is silently inert.

**Rule:** verify the deepest route of every section. Whenever a section owns
deeper routes, require a separate ancestor affordance (the breadcrumb's section
link) and drive it.

### L-D11 — Trusting a popover to flip itself away from the viewport edge

`since 2026-08-21` · `holds-while: popovers rendered into the app portal container do not side-flip; collisionPadding has no effect`

**Trap:** a hover card anchored to a full-width row is screenshotted from a top
row; from a bottom row it keeps `data-side="bottom"` and extends past the
viewport, and the part that fell off is the part you cannot see.

**Rule:** with the trigger at the **bottom** of its list, assert
`getBoundingClientRect().bottom` against `window.innerHeight`; non-negative
overflow is a defect however the screenshot reads. Bound content by the
positioner's `--available-height` rather than relying on flipping.

### L-D12 — Assuming a menu dispatches an item because it rendered

`since 2026-08-31` · `holds-while: the dropdown group wrapper attaches onClick to top-level items only`

**Trap:** a nested menu entry renders in the right place and does nothing on
click — the menu closes, no error, no toast, and any `keyPath` routing on the
parent never runs.

**Rule:** click every entry you add and assert its effect (dialog, request, store
field). Treat "closed and nothing happened" as the expected failure signature;
for a nested entry verify the child's own dispatch wiring.

### L-D14 — Linking to an agent document with the Work's binding id

`since 2026-09-05` · `holds-while: document Works carry no url and agentDocumentId names the binding row`

**Trap:** `work_versions.metadata.agentDocumentId` is the `agent_documents`
binding ROW id, not the document id the route resolves (`works.resource_id`,
`docs_xxx`); the mis-addressed link degrades silently to the documents index
instead of erroring, so click and navigation both look successful.

**Rule:** address an agent document by `works.resourceId`, using
`metadata.agentDocumentId` only as the binding gate. Verify any Work-to-resource
link in the running app by reading `location.pathname` and `document.title` — a
landing on a list page is the tell.

### L-S1 — Publishing to an assumed server target

`since 2026-07-24` · `holds-while: lh whoami does not print the effective serverUrl`

**Trap:** stripping a server env var and taking `lh whoami` as proof the ingest
targets production; `lh login` persists `serverUrl` in CLI settings and a local
DB may hold the synchronized profile.

**Rule:** inspect the effective CLI settings or run a data probe that
distinguishes environments. For production publishing without touching a local
login, use an isolated `LOBEHUB_CLI_HOME`.

### L-S2 — Trusting green gates as proof the app boots

`since 2026-07-29` · `holds-while: always`

**Trap:** Vite, Vitest, lint and tsc are green after a routing or module-graph
change, and the real renderer dies at the `ErrorBoundary` with
`Cannot access '<X>' before initialization` — Vitest resolves the graph in a
different order than the bundler.

**Rule:** boot the real surface, require the readiness probe to report a
non-error UI, inspect a screenshot. On a boot failure read `agent-browser
console` (the ErrorBoundary page shows no stack) before diagnosing. Keep
cross-module constants in the folder's leaf module; router-host component tests
cover the real outer-router composition.

### L-S3 — Verifying against an unfetched canary ref

`since 2026-07-30` · `holds-while: PROCESS.md Step 2 does not fetch canary itself`

**Trap:** rebasing onto a stale local `canary` and screenshotting the retired
product version.

**Rule:** fetch `origin canary`, record the resolved SHA, and verify it is an
ancestor of the test branch before starting the evidence environment.

### L-S5 — Driving a CDP port without proving its owner

`since 2026-07-30` · `holds-while: electron-dev.sh start treats any reachable CDP port as "already running", and app-probe checks a product-level marker only`

**Trap**, three shapes: 9222 belongs to another Electron project; it is LobeHub
but a sibling worktree's instance (the first `electron-dev.sh` started owns
9222/5173, and a product marker passes for every worktree); or the pool port is
owned by a different debugger — `wrangler`/`workerd` defaults to 9229, which is
pool id 7, and `electron-dev.sh start <id>` skips the launch with
`CDP already reachable`.

**Rule:** before collecting evidence, require all three: an Electron `Browser`
string on `/json/version` (a `wrangler/*` or `node` answer → pick another id),
a LobeHub renderer marker, and _your_ worktree's absolute source path plus a
marker unique to the change:

```bash
agent-browser --cdp 9222 eval "(async()=>{const t=await (await fetch('app://renderer/<repo-relative>.tsx')).text();return t.match(/_jsxFileName = \"[^\"]*\"/)[0]+' '+t.includes('<CHANGE_MARKER>')})()"
```

A wrong-worktree hit is someone else's session: never restart or reuse it —
start a pool instance (`electron-dev.sh start <id>`) or switch surface.

### L-S7 — Capturing evidence through a Vite that predates the code

`since 2026-08-06` · `holds-while: test-env.sh does not compare its resolved PORT with the running server, and nothing restarts Vite on a stale .vite/deps`

**Trap**, four shapes: the fixed version is in `node_modules` but a Vite started
before the install serves the old bundle for its lifetime; a leftover server
listens on a port that no longer matches `test-env.sh`, and the SPA dies with
`Failed to fetch dynamically imported module` while every module still returns
200 to `curl`; after a `git stash` the server keeps serving deleted files with
200; the dep optimizer wedges — `.vite/deps/*` answers 504 with a clean console
and `vite connected`.

**Rule:** prove the served bundle carries the change — fetch the relevant
`/node_modules/.vite/deps/*` chunk and grep a marker that cannot collide
(`SkillRow` also matches `addSkillRow`) — or restart the Vite **process**
(touching the config wedges the optimizer). Compare the running port with
`test-env.sh`'s resolved `PORT`; on a mismatch `stop-dev` and restart, and the
restarted server is yours to stop at teardown. On 504s from `.vite/deps`,
`rm -rf node_modules/.vite/deps` and restart Vite alone (`bun run dev:spa` is
its own process; reuse the same env file, leave the Next tree untouched).

### L-S8 — Reading a first-boot renderer crash as a defect of the change

`since 2026-08-10` · `holds-while: electron-dev.sh start reports Ready before the renderer is interactive`

**Trap:** the desktop Vite renderer serves a partially initialized module graph
on the first boot after a cold start; the app sits on the HTML shell with
`rootChildren: 0` and a TDZ `ReferenceError` from the router config.

**Rule:** reload once and re-probe before any conclusion. Only an error that
survives the reload belongs to the code.

### L-S9 — Trusting "migration pass" on the shared acceptance Postgres

`since 2026-08-16` · `holds-while: init-dev-env.sh migrate trusts drizzle's pass line, and every worktree shares lobehub-agent-testing-postgres`

**Trap**, two shapes: drizzle applies journal entries by `when` vs the newest
`created_at`, so a sibling worktree's same-numbered migration applied minutes
later makes yours skip silently with `✅ database migration pass` in \~40ms and
`relation ... does not exist` later; and a sibling suite truncates `postgres`
repeatedly, so a seeded user is gone seconds after `seed-user` reports success
(web auth 401 on `/api/auth/sign-in/email`).

**Rule:** after any migrate, assert the tables your fixtures need
(`select tablename from pg_tables where tablename like '<prefix>%'`); if
skipped, run the branch's SQL with `psql -v ON_ERROR_STOP=1` after stripping
`--> statement-breakpoint`, and treat the collision as a local artifact. Never
wait out or reset the shared database — create your own inside the container:

```bash
docker exec lobehub-agent-testing-postgres psql -U postgres -c "CREATE DATABASE <run>"
docker exec lobehub-agent-testing-postgres psql -U postgres -d "CREATE EXTENSION IF NOT EXISTS vector" < run > -c
export DATABASE_URL="postgresql://postgres:postgres@localhost:5433/<run>"
```

`init-dev-env.sh` honours the inherited `DATABASE_URL` (PROJECT.md §2). Drop
the database at teardown and verify the shared one still holds the other
session's rows.

### L-S14 — Claiming an image property from the prompt that asked for it

`since 2026-08-20` · `holds-while: always`

**Trap:** "transparent background" is added to the prompt and proven by the
prompt diff and a screenshot; the artwork model returns JPEG (no alpha possible)
and paints a checkerboard.

**Rule:** decode the produced bytes and assert the property numerically (alpha at
corners vs subject, format signature, dimensions); show compositional properties
over a contrasting surface. When the model cannot deliver it, produce it in code
after generation.

### L-S16 — Treating a listening dev-server process as a healthy long-run probe

`since 2026-08-26` · `holds-while: project probe scripts carry no connect/total timeouts`

**Trap:** Next dev stays alive and accepts TCP while never answering HTTP; an
unbounded `curl` blocks the monitor exactly when the failure begins.

**Rule:** explicit connect and total timeouts on every probe, record `000` as an
observation, keep the monitor advancing, and prove recovery with a successful
application request.

### L-S17 — Diagnosing the feature when the dev DB lost its seeded user row

`since 2026-09-01` · `holds-while: setup-auth.sh status reports green without a users row`

**Trap:** the list endpoint returns `{ items: [] }` and writes die on the
`user_id` foreign key inside a giant `Failed query: insert …`; auth still reads
green because `ctx.userId` needs no `sessions` row.

**Rule:** when reads are empty AND writes fail, `select id from users` in the DB
the running server actually uses (from the env file it was launched with, never
`test-env.sh` defaults). Re-seed with `init-dev-env.sh seed-user`, prove with a
real write, and re-run `setup-auth.sh web-seed` — the SPA auth gate still
redirects to `/signin` after the row is recreated.

### L-S19 — Putting your own work plan into `result.json` `plan[]`

`since 2026-09-02` · `holds-while: ingest prints "N planned but not executed" as a summary line and still publishes`

**Trap:** `plan[]` filled with the agent's task list ("find the root cause",
"fix and add a test"); items without `id` are numbered `case-N` and render as
permanent **未执行** rows on the user's board.

**Rule:** `plan[]` holds only what the user would accept or reject, each with a
stable `id` a case in the same round fulfills; one criterion → one item. Read
the ingest summary line: clean is `plan: N item(s)` with nothing after. Repair by
folding bogus ids into the real check with `supersedes: ['case-1', …]` in the
next round — never `run delete`, which destroys the round's real evidence too.

### L-S20 — Bootstrapping the isolated stack on the script's default DB port

`since 2026-09-03` · `holds-while: init-dev-env.sh defaults DB_PORT=5433 / REDIS_PORT=6380 instead of reading the managed containers' ports`

**Trap:** on a machine where the managed containers were created on 5434/6381
(`docker ps` → `lobehub-agent-testing-postgres` on `0.0.0.0:5434`), the default
dials another project's Postgres — `password authentication failed`
(`routine: 'auth_failed'`), or worse, a successful migrate against a database
that is not ours, followed by a healthy page whose every tRPC write fails.

**Rule:** read the host ports from `docker ps` first and pass them to every
subcommand and to the backgrounded `dev`
(`DB_PORT=5434 REDIS_PORT=6381 init-dev-env.sh …`). `auth_failed` on migrate is
a port mismatch, never a credentials problem.

### L-S21 — Starting the dev server by a relative path from a worktree

`since 2026-09-01` · `holds-while: init-dev-env.sh derives REPO_ROOT from its invocation path, and a worktree session's shell cwd can reset to the main checkout between tool calls`

**Trap:** `.agents/acceptance/scripts/init-dev-env.sh dev` by relative path
starts the **main checkout's** stack: the port answers, auth succeeds, the page
renders — only the code under test is absent. The same reset sends
`bun run check` / `bunx vitest run` to main, where the pre-change test files
"pass". Fetching `/src/*` through the Next origin falls through to the SPA shell,
so a marker grep "fails" against `<!DOCTYPE html>` and reads as a stale bundle.

**Rule:** absolute paths from the worktree. Before evidence, prove the SPA's
identity: resolve the Vite pid from its port and read its cwd
(`lsof -a -p <pid> -d cwd -Fn`), fetch the changed module from the **Vite**
origin (the Debug Proxy port) and require a unique marker — or drive the feature
once and require its server call in the log. Before trusting any gate,
`pwd`/`cd <worktree> &&` and confirm the NAME of the test you added appears in
the runner output. Distinct from L-S7: that is a stale bundle from the right
tree; this is a healthy bundle from the wrong tree.

### L-E21 — Evidence that cannot distinguish the two things the case compares

`since 2026-09-10` · `holds-while: a case asserts one artifact is unaffected by an operation on another`

**Trap:** proving `--new` forks a separate site, the round published two sites
whose pages were byte-identical (`contentHash` equal) and a request line that
printed only the response, not the URL asked for. The artifact showed the
expected string, so the case read as a pass — but curling the _new_ site would
have printed exactly the same bytes. The claim rested on a hand-typed section
header, not on anything in the output.

**Rule:** when a case asserts "X still serves its own content" or any other
independence between two objects, make the two distinguishable _before_
capturing: different content per object, and each request echoing the URL or id
it targeted. Ask of the artifact: if the wrong target had been requested, would
this file look different? If not, the case proves nothing.

### L-S22 — A per-account quota the round itself consumes, cleared for the wrong account

`since 2026-09-10` · `holds-while: artifact deployments are capped per plan (Free = 3 active) and the CLI authenticates as a seeded runtime user`

**Trap:** each publish leaves an active deployment, so the third run of a round
fails with `ARTIFACT_DEPLOYMENT_CAPACITY_LIMIT_REACHED` — which reads as a
regression in the code under test. The purge then ran against the smoke's
default `user_artifact_e2e` and reported "active before: 0" while the CLI, which
authenticates as the seeded runtime user, still held three.

**Rule:** identify the account the surface actually authenticates as (for the CLI,
the `user_id` on the seeded API key row) and clear the cap for _that_ id before
and between rounds. A quota error mid-round is an environment fact until the
account has been checked; do not debug it as product behaviour.

### L-S23 — Substituting a symlink farm for an install in a fresh worktree

`since 2026-09-18` · `holds-while: pnpm-workspace.yaml sets lockfile: false, and Turbopack resolves next/package.json from the workspace root it detects`

**Trap:** a new worktree has no `node_modules`, and a farm of symlinks into a
working checkout is quick and makes `vitest` and `tsrs` pass — so the tree looks
ready. The dev server then dies on `Could not find the Next.js package
(next/package.json)`, every route 500s, and the visible errors point elsewhere
(`Failed to resolve import "anser"` from a package-level dependency the farm
never linked). Falling back to `pnpm install` can fail outright: this repo
commits no lockfile, so a fresh resolve hits whatever the registry holds today
(seen: `No matching version found for @aws-sdk/token-providers@3.1134.0`).

**Rule:** for anything that boots the app, copy a working checkout's
`node_modules` — `cp -Rc` (APFS clonefile) takes \~100s and almost no disk for
6.8 GB. Copy the per-package `node_modules` too (\~100 of them; the root tree
alone leaves package-level deps unresolved), then symlink any workspace package
the branch adds into `node_modules/@lobechat/`. The `@lobechat/*` links inside
are relative and resolve to the worktree's own `packages/`, which is what keeps
the code under test in the path. A farm is fine for unit tests only.

### L-S24 — Waiting for a readiness code the server never returns

`since 2026-09-18` · `holds-while: the dev script allocates a free port per run and the app redirects unauthenticated root requests`

**Trap:** polling a remembered port (3010) for HTTP `200`. The script allocates a
port per run and prints it (`🔁 Next server URL: http://localhost:<port>/`, plus
a separate Vite port in the Debug Proxy line); and the app answers `/` with
`302` to `/signin` until the surface is authenticated. Both mistakes read as
"the server never came up" while it has been serving for minutes.

**Rule:** take both URLs from the log, never from memory or a default. Probe with
PROJECT.md's predicate as written — any code but `000` — and confirm health by
following the redirect, not by demanding `200` at the root.

### L-S25 — dev:static 重启后 dist/renderer 被清空

`since 2026-09-20` · `holds-while: dev.mjs 的 renderer Vite dev server 在启动时删除 renderer outDir`

**Trap:** `DESKTOP_RENDERER_STATIC=1 electron-dev.sh start|restart` 后立刻驱动页面，
只看到 `Internal Server Error`（静态 handler 报 `ENOENT dist/renderer/apps/desktop/index.html`）。
dev.mjs 每次启动都会拉起 renderer Vite dev server，而后者启动即清空
`apps/desktop/dist/renderer`；静态产物是在启动序列里被删的，与是否使用静态模式无关。

**Rule:** 每次 `start`/`restart` 之后、驱动之前，先 `cd apps/desktop && pnpm build:renderer`
（约 25s）并确认 `dist/renderer/apps/desktop/index.html` 存在。同一个 dev.mjs 生命周期内
的后续重启不会再次清空；改用 `restart` 而不是 `start` 时也按同一规则处理。

### L-E22 — 用 .md 文件充当 text 证据

`since 2026-10-21` · `holds-while: lh acceptance run ingest 按扩展名推断证据类型，.md → markdown`

**Trap:** 计划项声明 `requiredEvidence: ["text"]`，唯一的文本证据是 `assets/*.md`。`ingest --dry-run`
不报错，正式发布却返回 `publicationStatus: partial`，这些检查被记成 `uncertain`。原因是 `.md`
被存成 `markdown` 类型，不算 `text`。

**Rule:** 文本类执行记录用 `.txt` 或 `.json` 保存；必须用 Markdown 排版时，另附一份同内容的
`.txt`。发布后用 `lh acceptance run result list --run <id> --json` 核对每项 verdict。已发布的轮次
用 `lh acceptance run result submit --type text --file <x>.txt --verdict ...` 补交，不要新开一轮。

### L-E23 — Capturing a real user's private content as evidence

`since 2026-10-26` · `holds-while: always`

**Trap:** the report reproduces a bug on the real page the user linked (a
`/share/t/<id>` topic of their own). The screenshots show the conversation as is,
including a family member's photo, and ingest publishes them.

**Rule:** before capture, build the case on placeholder data: `lh topic import`
of placeholder messages, `lh topic share` it, and unshare and delete it in
teardown. When only the real page reproduces the case, redact faces, photos and
personal text before ingest. Open every image before ingest; if a published
round still leaks content, `lh acceptance run delete <runId> --yes` and republish.

### L-E24 — After-only evidence for bug, UX, or performance fixes on existing UI

`since 2027-01-02` · `holds-while: ingest does not require a before/after comparison pair on bug-fix or perf-optimization rounds`

**Trap:** an acceptance round for a CLS/LCP optimization, focus/click bug, or
error-handling fix on an existing page uploads only post-fix screenshots,
videos, or metrics (`CLS = 0`, error shown). The reviewer sees a working page
but cannot tell what was broken before or how much improved.

**Rule:** for any fix or performance optimization affecting an existing UI or
user flow, capture both the pre-change baseline (the branch's `merge-base` with
`origin/canary`, gated on a measured version signal per `probe-mock-patterns.md`
A6) and the delivered branch under the same viewport, origin, and action
sequence. Attach a `comparison` pair (`role: "before"` and `role: "after"`,
shared `id`, `layout: "horizontal"`, measured `label`) for every visual,
layout, focus, or error-state delta, and a native `metric-comparison`
(`datasets[]` + `visualizations[]`) for quantitative metrics (CLS, LCP/timing,
request/font/chunk counts). Only brand-new UI with no prior state is exempt.

### L-E24 — Passing a modified-UI case on after-only screenshots without a canary before/after pair

`since 2026-12-24` · `holds-while: ingest does not verify that UI-changing checks attach a comparison pair`

**Trap:** capturing only the delivered branch's screenshots for a UI overhaul and
approving the round because every post-change check renders cleanly; reviewers
cannot see what actually changed or verify that old clutter/bugs were removed.

**Rule:** for every check that changes existing user-visible UI, require a
`comparison` pair (`role: "before"` on base/canary, `role: "after"` on the
delivered branch) captured on the exact same view, viewport, and fixture data,
gated by a measured DOM/style version signal (`probe-mock-patterns.md` A6) so
stale HMR/Turbopack builds cannot masquerade as the other half. Both plan
review and final evidence review must reject modified-UI cases missing their
`comparison` pair unless the UI had no prior state.

### L-E25 — Using static or pulsed screenshots instead of video for flicker, transition, or timing-window UI checks

`since 2026-12-25` · `holds-while: ingest does not verify that flicker, animation, or short timing-window checks attach video evidence rather than static screenshots`

**Trap:** a UI bug or guard occurs inside a short window (for example a 150ms
`pointer-events: none` lockout during scrolling), which is shorter than a
single `agent-browser screenshot` round-trip. Working around it with static
screenshots captured during synthetic pulse bursts forces reviewers to trust
numbers in `.txt` logs instead of seeing the actual flicker, transition, or
lockout recovery directly.

**Rule:** for any check asserting flicker, absence of flicker, hover or layout
transitions, animations, or sub-second timing windows, record 30fps+ video
with `agent-browser record start <path.mp4> --fps 30 --cursor`, attach
timestamped `chapters` (`step` / `check` / `flag`) verified against extracted
frames, and pair `before` / `after` videos as a `comparison` pair when changing
existing UI. Static screenshots and DOM timing logs may supplement video but
never replace it. Both plan review and final evidence review must reject
screenshot-only plans and reports for temporal UI claims.

### L-S26 — 在坏掉的根 `.env` 上原地硬修

`since 2026-10-23` · `holds-while: init-dev-env.sh 在根 .env 存在时直接退出，dev-server.md 只写了「有 .env 用现有配置」这一条分支`

**Trap:** repo 根目录有 `.env`（Neon 口令已失效，或 `DATABASE_URL` 被指到本地库但 schema 落后、缺
`agent_history_jobs`），于是走「有 `.env` 就用现有配置」这条分支：`bun run dev` 起来但登录 500，
`setup-auth.sh` 又提示 `root .env exists; do not seed or modify this DB`。接下来会去改根 `.env`、改
`node_modules` 里的依赖硬救 —— 那都是别人的本地配置，救回来也只是这一轮能跑，下一轮照旧。

**Rule:** 根 `.env` 起不来就离开它：`git worktree add --detach /tmp/<slug> <ref-or-sha>` 开一棵没有
根 `.env` 的树（`--detach`：正在检出的分支不能重复 checkout），再把这条路径走完整 —— 按 L-S23 复制
一份可用的 `node_modules`（含各 package 自己的），按 L-S20 从 `docker ps` 取容器真实端口，按 L-S9
在容器里建 per-run 库并导出 `DATABASE_URL`，然后 `init-dev-env.sh setup-db` → `migrate` →
`seed-user` → `dev`（脚本一律用绝对路径，L-S21；端口从日志取，L-S24）。worktree 路径写进 report，
teardown 时 `clean` 停服、删掉这个库、`git worktree remove` 移除这棵树。不要在被改坏的根 `.env` 上
继续调试。

### L-S27 — Taking Web evidence after a standalone `apps/cli` install

`since 2026-10-25` · `holds-while: apps/cli/pnpm-workspace.yaml lists ../../packages/* as its own workspace projects`

**Trap:** running `cd apps/cli && pnpm install` (PROJECT.md §6) in the worktree that also
serves the Web surface. The CLI's workspace covers the shared packages, so the install
rewrites their `packages/*/node_modules` links to point into `apps/cli/node_modules/.pnpm`.
The server keeps working, but the SPA now loads a second React copy: routes fail with
`The requested module '/apps/cli/node_modules/.pnpm/…' does not provide an export named
'useSyncExternalStore'` and the page shows the error boundary, which reads like a broken
build of the change under test.

**Rule:** after a standalone CLI install, count the links that point into it
(`find packages/*/node_modules -maxdepth 2 -type l -lname '*apps/cli/node_modules*'`).
If any exist, run `pnpm install --force` at the root (a plain install reports "Already
up to date" and leaves them), delete `node_modules/.vite`, and restart the dev server
before capturing Web evidence.
