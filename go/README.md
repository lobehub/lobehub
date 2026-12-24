# LobeHub Go services

One Go module for the services of LobeHub that are written in Go. LobeHub works without them: nothing in the main server calls this code unless a deployment turns it on, and the Docker image does not contain it yet.

| Path                              | Content                                                                      |
| --------------------------------- | ---------------------------------------------------------------------------- |
| `cmd/hello`                       | The open-source program. It only passes `business.Default()` to `server.Run` |
| `server`                          | Configuration, start and stop, health checks, the internal port              |
| `caller`                          | Which internal service sent a request, by its own token                      |
| `business`                        | Business Slots: what a deployment may replace                                |
| `hello/store`                     | Queries, the generated code for them, and `grants.sql`                       |
| `hello`                           | An example service that uses every layer                                     |
| `gateway`, `cmd/gateway`          | Carries events to clients, calls to devices ([README](gateway/README.md))    |
| `loop`, `cmd/loop-*`              | Runs agents, and watches over their turns ([README](loop/README.md))         |
| `agent/`                          | What the gateway and the agent loop share                                    |
| `testdb`                          | A database for each test, built from the real migrations                     |
| `gen`, `schema.sql`, `*/store/db` | Generated. Do not edit                                                       |

## Generated code

```bash
bun run go:generate
```

- **Protobuf:** the definitions are in [`proto/`](../proto). `buf` writes Go code to `gen` and TypeScript code to [`packages/proto`](../packages/proto).
- **Database:** the tables are defined only in Drizzle. `schema.sql` is an export of all of them, and sqlc checks the queries against it. `bun run db:generate` updates the export too. Go never migrates the database.

`schema.sql` is for sqlc and cannot create a database. Which tables a service may touch is decided by its `grants.sql`. Defaults that Drizzle fills in from code, such as a new `updated_at` on every update, are not part of the SQL, so a query has to set them itself.

## Business Slots

Another module replaces a slot by calling `server.Run` with its own values:

```go
func main() {
	slots := business.Default()
	slots.Greeting = greet
	server.Run(slots)
}
```

Code that a deployment needs must not be in an `internal` package.

## Configuration

| Variable                                  | Meaning                                                                                                                                                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `HELLO_SERVICE_TOKENS`                    | Required. `name=token` pairs separated by commas, one token per caller, at least 32 characters. A name has lowercase letters, digits and hyphens. To rotate a token, list the caller twice |
| `HELLO_DATABASE_URL`, else `DATABASE_URL` | LobeHub's database. Use an account with the rights in [`grants.sql`](hello/store/grants.sql)                                                                                               |
| `HELLO_INTERNAL_ADDR`                     | Where the internal port listens, `127.0.0.1:3311` by default. Do not expose it                                                                                                             |

`GET /healthz` answers while the process runs, `GET /readyz` when the database answers too.

## Tests

```bash
docker run --rm -d -p 127.0.0.1:55432:5432 -e POSTGRES_PASSWORD=test pgvector/pgvector:pg17
export GO_TEST_DATABASE_URL=postgres://postgres:test@127.0.0.1:55432/postgres
cd go && go vet ./... && go test -race -count=1 ./...
```

`-count=1` matters: Go caches results without noticing a changed migration. The databases are left behind when a run is killed, so use a container that can be thrown away.

Tests that need the database are skipped without the variable, except in CI. The gateway and the agent loop also need a disposable Redis 7 in `GO_TEST_REDIS_URL`, and `-tags nodynamic` on every command. Set `GO_TEST_TYPESCRIPT=1` to also run the TypeScript client against the server.
