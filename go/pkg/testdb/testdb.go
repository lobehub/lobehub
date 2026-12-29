// Package testdb gives a test its own copy of LobeHub's database, built from
// the real migrations and with the triggers that are installed apart from them.
package testdb

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Env names a disposable PostgreSQL with pgvector. The user must be allowed to
// create databases and roles.
const Env = "GO_TEST_DATABASE_URL"

// lockID keeps the test processes of one `go test` run from building the
// template or creating a role at the same time.
const lockID = 0x6c6f6265 // "lobe"

// DB is a database that exists until the test ends.
type DB struct {
	// Owner may do everything. Tests use it to prepare and inspect rows.
	Owner *pgxpool.Pool
	// URL connects as the role of the service, limited to its grants.
	URL string
}

// Service returns a pool that is limited to the grants of the service.
func (d DB) Service(t testing.TB) *pgxpool.Pool {
	t.Helper()
	return connect(t, d.URL)
}

// A trigger acts with the rights of whoever writes the row. Without these, a
// test does not notice what a service must be granted besides its own tables.
//
//go:embed triggers.sql
var triggers string

// Open creates a copy of LobeHub's database. The grants file names the role
// that is granted.
func Open(t testing.TB, grants, role string) DB {
	t.Helper()
	_, file, _, _ := runtime.Caller(0)
	migrations := read(t, filepath.Join(filepath.Dir(file), "../../../packages/database/migrations"))
	return open(t, append(migrations, triggers), grants, role)
}

// OpenFrom does the same with the Drizzle migrations of another database.
func OpenFrom(t testing.TB, migrations, grants, role string) DB {
	t.Helper()
	return open(t, read(t, migrations), grants, role)
}

func open(t testing.TB, migrations []string, grants, role string) DB {
	t.Helper()
	address := os.Getenv(Env)
	if address == "" {
		if os.Getenv("CI") != "" {
			t.Fatalf("%s is not set", Env)
		}
		t.Skipf("%s is not set", Env)
	}
	ctx := context.Background()
	admin, err := pgx.Connect(ctx, address)
	check(t, err)
	name := "test_" + strings.ToLower(rand.Text())
	t.Cleanup(func() {
		_, _ = admin.Exec(ctx, "DROP DATABASE IF EXISTS "+name+" WITH (FORCE)")
		_ = admin.Close(ctx)
	})
	prepare(t, admin, address, name, role, migrations)

	owner := connect(t, with(t, address, name, ""))
	sql, err := os.ReadFile(grants)
	check(t, err)
	_, err = owner.Exec(ctx, string(sql))
	check(t, err)
	return DB{Owner: owner, URL: with(t, address, name, role)}
}

// prepare creates the role and the database under the lock. The template is
// built once per state of the migrations.
func prepare(t testing.TB, admin *pgx.Conn, address, name, role string, migrations []string) {
	t.Helper()
	ctx := context.Background()
	_, err := admin.Exec(ctx, "SELECT pg_advisory_lock($1)", lockID)
	check(t, err)
	defer func() { _, _ = admin.Exec(ctx, "SELECT pg_advisory_unlock($1)", lockID) }()

	exists := func(query, value string) (found bool) {
		t.Helper()
		check(t, admin.QueryRow(ctx, "SELECT EXISTS ("+query+")", value).Scan(&found))
		return found
	}
	if !exists("SELECT FROM pg_roles WHERE rolname = $1", role) {
		_, err = admin.Exec(ctx, "CREATE ROLE "+pgx.Identifier{role}.Sanitize())
		check(t, err)
	}
	digest := sha256.Sum256([]byte(strings.Join(migrations, "\x00")))
	template := "lobehub_" + hex.EncodeToString(digest[:8])
	if !exists("SELECT FROM pg_database WHERE datname = $1", template) {
		// Only a finished template gets the name that others look for.
		unfinished := template + "_new"
		for _, sql := range []string{
			"DROP DATABASE IF EXISTS " + unfinished,
			"CREATE DATABASE " + unfinished,
		} {
			_, err = admin.Exec(ctx, sql)
			check(t, err)
		}
		migrate(t, with(t, address, unfinished, ""), migrations)
		_, err = admin.Exec(ctx, "ALTER DATABASE "+unfinished+" RENAME TO "+template)
		check(t, err)
	}
	_, err = admin.Exec(ctx, "CREATE DATABASE "+name+" TEMPLATE "+template)
	check(t, err)
}

// read returns the migrations in the order of Drizzle's journal.
func read(t testing.TB, dir string) []string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(dir, "meta/_journal.json"))
	check(t, err)
	var journal struct{ Entries []struct{ Tag string } }
	check(t, json.Unmarshal(raw, &journal))
	out := make([]string, len(journal.Entries))
	for i, entry := range journal.Entries {
		sql, err := os.ReadFile(filepath.Join(dir, entry.Tag+".sql"))
		check(t, err)
		out[i] = string(sql)
	}
	if len(out) == 0 {
		t.Fatal("the journal lists no migrations")
	}
	return out
}

// migrate runs everything in one transaction, as Drizzle does.
func migrate(t testing.TB, address string, migrations []string) {
	t.Helper()
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, address)
	check(t, err)
	defer func() { _ = conn.Close(ctx) }()
	check(t, pgx.BeginFunc(ctx, conn, func(tx pgx.Tx) error {
		for i, migration := range migrations {
			for _, sql := range strings.Split(migration, "--> statement-breakpoint") {
				if _, err := tx.Conn().PgConn().Exec(ctx, sql).ReadAll(); err != nil {
					return fmt.Errorf("migration %d: %w", i, err)
				}
			}
		}
		return nil
	}))
}

func with(t testing.TB, address, database, role string) string {
	t.Helper()
	out, err := rewrite(address, database, role)
	check(t, err)
	return out
}

func rewrite(address, database, role string) (string, error) {
	u, err := url.Parse(address)
	if err != nil {
		return "", err
	}
	u.Path = "/" + database
	// PostgreSQL reads a plus sign as itself, not as a space.
	u.RawQuery = strings.ReplaceAll(u.RawQuery, "+", "%2B")
	query := u.Query()
	// Either of them would win over the path.
	query.Del("database")
	query.Del("dbname")
	if role != "" {
		query.Set("role", role)
	}
	u.RawQuery = strings.ReplaceAll(query.Encode(), "+", "%20")
	// Migrations must never run against another database than the test's own.
	config, err := pgx.ParseConfig(u.String())
	if err != nil {
		return "", err
	}
	if config.Database != database || config.RuntimeParams["role"] != role {
		return "", fmt.Errorf("%s has special characters that are not percent-encoded", Env)
	}
	return u.String(), nil
}

func connect(t testing.TB, address string) *pgxpool.Pool {
	t.Helper()
	pool, err := pgxpool.New(context.Background(), address)
	check(t, err)
	t.Cleanup(pool.Close)
	return pool
}

func check(t testing.TB, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
