package keys

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// A prefix ends with a colon. Permissions such as "agent:update:all" do not.
var name = regexp.MustCompile("[\"`]agent:([a-z-]+):(?:v[0-9]+:)?[\"`{]")

func TestNamesDoNotOverlapWithLobeHub(t *testing.T) {
	source, err := os.ReadFile("keys.go")
	if err != nil {
		t.Fatal(err)
	}
	var areas []string
	for _, found := range name.FindAllStringSubmatch(string(source), -1) {
		areas = append(areas, found[1])
	}
	if want := []string{"catalog", "context", "exec", "gateway", "peer", "signal"}; !slices.Equal(areas, want) {
		t.Fatalf("second parts: %v, want %v", areas, want)
	}
	for _, area := range areas {
		if slices.Contains(LobeHub, area) {
			t.Errorf("agent:%s: belongs to LobeHub Server", area)
		}
	}
}

// A name that is written somewhere else is not in the list that others rely on.
func TestNamesAreOnlyWrittenHere(t *testing.T) {
	err := filepath.WalkDir("../..", func(path string, entry fs.DirEntry, err error) error {
		if err != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") || filepath.Base(path) == "keys.go" {
			return err
		}
		source, err := os.ReadFile(path)
		if found := name.Find(source); found != nil {
			t.Errorf("%s names %s…, which belongs in agent/keys", path, found)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}
