---
name: go-api
description: 'Keep the API service in Go (`go/pkg/api`, ConnectRPC below `/rpc`) and the tRPC procedures it also answers the same. Use before changing `packages/database/src/models/message/stats.ts` or another counterpart in the map, in either language, before adding a method to `proto/lobehub/api`, and when `Go Follows TypeScript` names the Go API.'
---

# APIs in Go

Some tRPC procedures are answered by a second service too, `go/cmd/api`. A user chooses in Labs (`enableGoApi`) which one the app asks, and must see the same from both. `AGENTS.md` has the policy: change both in one pull request. This skill tells how.

The service is optional. Without `GO_API_URL` on the main server the choice is not offered, and tRPC answers everything. So a procedure is never removed from tRPC because Go has it.

## How a request gets there

1. `goApiLink` (`packages/trpc/src/goApi/link.ts`) sends the procedures in `GO_API_METHODS` to `/rpc/<service>/<method>`, in the JSON of Connect, when the user has chosen Go. An error is shown and never retried with tRPC, or nobody would notice that Go is broken.
2. A gateway sends `/rpc` to the service, or the main server passes it on (`apps/server/src/services/goApi/forward.ts`). Both keep the path.
3. The service checks by itself who sent the request (`go/pkg/api/identity`), and never asks the main server. It has the public keys of the OIDC service, and reads in the database whether the account is still active and in the workspace. See [who may call it](#who-may-call-it).
4. The method reads the database with the rights in `go/pkg/api/store/grants.sql`.

Other services can call the same methods with gRPC, at the same port without the prefix.

## Who may call it

A caller shows one of two tokens, in `Oidc-Auth` or as `Authorization: Bearer`:

- **The access token of one of LobeHub's own apps**: desktop, mobile or CLI. They got it from the OIDC service when the user signed in.
- **An `api-ticket`**, for a page in the browser. It only has the cookie of a session, which the OIDC service cannot read. So `packages/trpc/src/goApi/ticket.ts` asks the tRPC procedure `goApi.getTicket` for a ticket, which the OIDC service signs. It names the user, is good for five minutes here and nowhere else, and is used for every call until then.

Cookies, API keys, tokens of other OAuth apps and those of running agents are refused. They can be limited to scopes, which no method here knows yet, and go on using tRPC.

Then Go looks into the database, on every call: no ban, no "sign out everywhere" after the token was made, and a membership for the workspace in `X-Workspace-Id`. Somebody who is not a member sees their own data, as with tRPC.

`unauthenticated` signs the user out of the desktop app, so Go only says it about a token or an account. Without the keys it says `unavailable`.

## Changing what both answer

1. Find the counterpart in [the map](references/map.md).

2. Add a case to the shared file in `bothLanguages` first. It has rows and the answers expected for them. See both tests fail:

   ```bash
   bun run check --test packages/database/src/models/__tests__/messages/message.stats.bothLanguages.test.ts
   cd go && GO_TEST_DATABASE_URL=postgres://… go test ./pkg/api/...
   ```

   Without `GO_TEST_DATABASE_URL` the Go tests that need a database are skipped.

3. Change both until they pass. When the answers differ, decide which one is wrong instead of changing the case.

4. After changing a proto file, a query or a table in Drizzle, run `bun run go:generate` and commit what it writes.

What often differs:

- **Who may see a row.** `MessageScope` and the helpers in `packages/database/src/utils` add conditions to every query: deleted rows, rows of visitors, private topics of others in a workspace. The SQL in Go has each of them written out, so a new condition there is a change here.
- **Time zones.** Days are those of the server's time zone. Both read `TZ`; run the tests with another one too.
- **Numbers.** `int64` is a string in the JSON of Connect and a `bigint` in TypeScript. `packages/trpc/src/goApi/calls.ts` turns it into what the procedure returns.
- **Order.** Rows that tie need a second key in both, or the lists differ from one call to the next.

When only one side needs a change, say why on a line of the pull request description: `- Go API: <reason>`. The check looks at file names alone. Passing it does not show that the answers agree; the shared cases do.

## Adding a method

Take a query that only reads, and that the app calls through tRPC as it is. A procedure with more middlewares than `wsCompatProcedure`, a database and its models has a rule that Go would miss; `apps/server/src/services/goApi/procedures.test.ts` refuses it.

1. Proto: the method in `proto/lobehub/api/v1`. Only add fields to what exists.
2. Go: the query in `go/pkg/api/store/queries`, the method in a package of its service, which `go/pkg/api/server/server.go` mounts. A new table needs a line in `grants.sql`, **and the right has to be given to the account in every deployment before the new version starts**.
3. TypeScript: the procedure in `packages/trpc/src/goApi/methods.ts`, and its call in `calls.ts`. Move the query into a file of its own when the one it is in holds others, so that the check does not fire for those.
4. Shared cases for both tests, and their folder in `paths` of `.github/workflows/go.yml`.
5. `PAIRS` in `.github/scripts/go-api-changes.mjs`, and a row in the map. A test checks that both have every method.

Old apps keep calling what they know. Do not rename or remove a method or a field, and give a new request field a meaning when it is absent.

Deploy Go before the main server when a method is new: the main server tells the app to call it.

## Running it

`go/README.md` has the settings. Locally, next to an OIDC service that has `api=<token>` in `OIDC_SERVICE_TOKENS` and the `JWKS_KEY` of the main server:

```bash
cd go && API_DATABASE_URL=$DATABASE_URL OIDC_SERVICE_URL=http://127.0.0.1:3311 OIDC_SERVICE_TOKEN=<token> go run ./cmd/api
```

Then start the main server with `GO_API_URL=http://127.0.0.1:3314`, and turn on the switch in Settings → Labs. In the network panel, the requests of the Stats page go to `/rpc/lobehub.api.v1.StatsService/…`.
