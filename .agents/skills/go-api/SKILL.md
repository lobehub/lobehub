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
3. The service asks `HostService/Authenticate` of the main server who sent the request. That one runs the real tRPC context and `wsCompatProcedure` under the name of the real procedure, so sessions, tokens, API keys with their scopes, and workspaces are decided in one place. Go has no rule about them.
4. The method reads the database with the rights in `go/pkg/api/store/grants.sql`.

Other services can call the same methods with gRPC, at the same port without the prefix.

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

Take a query that only reads, and that the app calls through tRPC as it is. A procedure with more middlewares than `wsCompatProcedure`, a database and its models has a rule that Go would miss; `apps/server/src/services/goApi/host.test.ts` refuses it.

1. Proto: the method in `proto/lobehub/api/v1`. Only add fields to what exists.
2. Go: the query in `go/pkg/api/store/queries`, the method in a package of its service, which `go/pkg/api/server/server.go` mounts. A new table needs a line in `grants.sql`, **and the right has to be given to the account in every deployment before the new version starts**.
3. TypeScript: the procedure in `packages/trpc/src/goApi/methods.ts`, and its call in `calls.ts`. Move the query into a file of its own when the one it is in holds others, so that the check does not fire for those.
4. Shared cases for both tests, and their folder in `paths` of `.github/workflows/go.yml`.
5. `PAIRS` in `.github/scripts/go-api-changes.mjs`, and a row in the map. A test checks that both have every method.

Old apps keep calling what they know. Do not rename or remove a method or a field, and give a new request field a meaning when it is absent.

Deploy Go before the main server when a method is new: the main server tells the app to call it.

## Running it

`go/README.md` has the settings. Locally, next to a main server with `INTERNAL_RPC_PORT=3313` and `INTERNAL_RPC_TOKENS=api=<token>`:

```bash
cd go && API_DATABASE_URL=$DATABASE_URL API_HOST_URL=http://127.0.0.1:3313 API_HOST_TOKEN=<token> go run ./cmd/api
```

Then start the main server with `GO_API_URL=http://127.0.0.1:3314`, and turn on the switch in Settings → Labs. In the network panel, the requests of the Stats page go to `/rpc/lobehub.api.v1.StatsService/…`.
