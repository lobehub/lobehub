package testdb

import (
	"testing"

	"github.com/jackc/pgx/v5"
)

// PostgreSQL URLs may name the database in the query, which wins over the path.
// A test must still get its own database, not the one of the administrator.
func TestURLNamesTheDatabaseOfTheTest(t *testing.T) {
	for _, query := range []string{"", "?dbname=postgres", "?database=postgres", "?database=a&dbname=b&sslmode=disable"} {
		config, err := pgx.ParseConfig(with(t, "postgres://user:secret@localhost:5432/postgres"+query, "test_own", "service"))
		if err != nil {
			t.Fatal(err)
		}
		if config.Database != "test_own" || config.RuntimeParams["role"] != "service" {
			t.Errorf("%q: database %q, role %q", query, config.Database, config.RuntimeParams["role"])
		}
	}
}

func TestURLKeepsTheOtherOptions(t *testing.T) {
	config, err := pgx.ParseConfig(with(t, "postgres://localhost/postgres?options=-c%20search_path%3Da%2Bb&password=a+b", "test_own", "service"))
	if err != nil {
		t.Fatal(err)
	}
	if got := config.RuntimeParams["options"]; got != "-c search_path=a+b" {
		t.Errorf("options: %q", got)
	}
	if config.Password != "a+b" {
		t.Errorf("password: %q", config.Password)
	}
}
