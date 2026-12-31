package store

import (
	"os"
	"path/filepath"
	"regexp"
	"testing"
)

// A null test of an extracted jsonb value, as in LobeHub's own guard.
var jsonbNullTest = regexp.MustCompile(`(?i)(?:->>?|#>>?)\s*(?:'[^']*'|@\w+|\$\d+|\w+)(?:\s*(?:\)|::\s*\w+(?:\s*\[\s*\])?))*\s*IS\s+(?:NOT\s+NULL|NULL|DISTINCT\s+FROM)\b`)

// The planner of pg_search crashes on it when the table has a bm25 index, also
// when it is empty. The databases of the tests have no such index, so only the
// text can tell. Compare the value with a coalesce to an empty text instead.
func TestNoNullTestsOfJSONValues(t *testing.T) {
	for _, bad := range []string{`metadata ->> 'x' IS NULL`, `(m.metadata #>> '{a,b}')::text is not null`, `(state -> 'x') IS DISTINCT FROM 'y'`} {
		if !jsonbNullTest.MatchString(bad) {
			t.Fatalf("%s is not found", bad)
		}
	}
	files, err := filepath.Glob("queries/*.sql")
	if err != nil || len(files) == 0 {
		t.Fatal(files, err)
	}
	for _, file := range files {
		raw, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		if found := jsonbNullTest.FindString(string(raw)); found != "" {
			t.Errorf("%s: %s", file, found)
		}
	}
}
