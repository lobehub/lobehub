---
name: go-api
description: 'Keep the API service in Go (`go/pkg/api`, ConnectRPC below `/rpc`) and the tRPC procedures it also answers the same. Use before changing `packages/database/src/models/message/stats.ts` or another counterpart in the map, in either language, before adding a method or a service to `proto/lobehub/api`, and when `Go Follows TypeScript` names the Go API.'
---

# APIs in Go

Some tRPC procedures are answered by a second service too, `go/cmd/api`. A user chooses in Labs (`enableGoApi`) which one the app asks, and must see the same from both. `AGENTS.md` has the policy: change both in one pull request. This skill tells how.

For now the service is optional: without `GO_API_URL` on the main server the choice is not offered, and tRPC answers everything. As long as that is so, a procedure stays in tRPC when Go has it too. The service must not need the main server to work.

A service can also exist in Go alone, such as `DeviceKeyService`. See [a service without a procedure](#a-service-without-a-procedure).

## How a request gets there

1. `goApiLink` (`packages/trpc/src/goApi/link.ts`) sends the procedures in `GO_API_METHODS` to `/rpc/<service>/<method>`, in the JSON of Connect, when the user has chosen Go. An error is shown and never retried with tRPC, or nobody would notice that Go is broken.
2. A gateway sends `/rpc` to the service, or the main server passes it on (`apps/server/src/services/goApi/forward.ts`). Both keep the path.
3. The service checks by itself who sent the request (`go/pkg/api/identity`), and never asks the main server. It has the public keys of the OIDC service and the secret of the website's cookie, and reads the session, the account and the workspace in the database. See [who may call it](#who-may-call-it).
4. The method reads the database with the rights in `go/pkg/api/store/grants.sql`.

Other services can call the same methods with gRPC, at the same port without the prefix.

## Who may call it

Whoever may call tRPC, with the same credential and in the same order as in `createLambdaContext` (`packages/trpc/src/lambda/context.ts`). There is no credential of its own, so a client sends here what it sends to tRPC.

1. **`X-API-Key`** is refused with `permission_denied`, whatever else the request has. API keys go on using tRPC: they are limited to scopes, which no method here knows yet, and those of a workspace depend on its plan.
2. **`Oidc-Auth`**, the access token of a login in the desktop app, the mobile app or the CLI. Go checks it with the public keys of the OIDC service, which it keeps. A token for some scopes only, for an app instead of a user, or of a running agent is not a login.
3. **The cookie of a session**, which a browser sends by itself. Go checks its signature with `AUTH_SECRET`, as Better Auth does, and looks the session up in the database every time, so signing out counts at once. It only reads sessions: signing in, prolonging and signing out stay with Better Auth in the main server. `go/pkg/api/identity/website.go` reads the cookie; `src/libs/better-auth/bothLanguages/session.json` has the cases that both are tested with.

As with tRPC, a token that is not valid is ignored when there is a good session, and one of a user who is banned or has signed out everywhere is not.

Whoever has `AUTH_SECRET` can sign a cookie for a session, so never log it or repeat it in an error.

Then Go looks into the database, on every call: no ban, no "sign out everywhere" after a token was made, and a membership for the workspace in `X-Workspace-Id`. Somebody who is not a member sees their own data, as with tRPC.

`unauthenticated` signs the user out of the desktop app, so Go only says it about a credential or an account. When it has no keys yet because the OIDC service does not answer, it says `unavailable` about a token. With keys it goes on without that service.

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

## A service without a procedure

Only when the owner of the feature has decided that it needs no tRPC: without `GO_API_URL` the feature is not there at all.

- **Calling it:** `createGoApiClient` (`packages/trpc/src/goApi/client.ts`), in a file in `src/services`. It does not ask for the choice in Labs, and there is nothing to fall back to. Nothing goes into `GO_API_METHODS`, `calls.ts` or `PAIRS`.
- **Without the service:** ask `serverConfigSelectors.enableGoApi`, and say on the page that the feature is not available.
- **Writing:** tables are still defined and migrated in Drizzle, with a comment that Go writes them. What is only tried out can be in Redis instead, below a prefix of its own, as `DeviceKeyService` does. Grant each right by itself in `grants.sql`. Change what belongs together in one statement or transaction, and make a repeated call harmless, because a client repeats what it got no answer for. Connect never takes a write as `GET`, and a page of another site cannot send its content types, so the cookie needs no further protection; do not mark a method that writes with `NO_SIDE_EFFECTS`.
- **The map:** list it under "Only in Go".

## Running it

`go/README.md` has the settings. Locally, next to an OIDC service that has `api=<token>` in `OIDC_SERVICE_TOKENS` and the `JWKS_KEY` of the main server, and with `APP_URL`, `AUTH_SECRET` and `DATABASE_URL` as the main server has them:

```bash
cd go && OIDC_SERVICE_URL=http://127.0.0.1:3311 OIDC_SERVICE_TOKEN=<token> go run ./cmd/api
```

Then start the main server with `GO_API_URL=http://127.0.0.1:3314`, and turn on the switch in Settings → Labs. In the network panel, the requests of the Stats page go to `/rpc/lobehub.api.v1.StatsService/…`.
