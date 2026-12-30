package redisdb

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
	if want := []string{"catalog", "context", "device", "device-route", "exec", "gateway", "trace"}; !slices.Equal(areas, want) {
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
			t.Errorf("%s names %s…, which belongs in internal/redisdb", path, found)
		}
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
}

// ElastiCache Serverless gives channels a slot, and refuses a script that sends
// to another one than that of its keys, after its changes. No other Valkey does.
func TestScriptsDoNotPublish(t *testing.T) {
	publishes := regexp.MustCompile(`(?i)redis\.p?call\(\s*['"]S?PUBLISH`)
	for _, root := range []string{"../..", "../../../apps/server/src/services/goAgentRuntime"} {
		err := filepath.WalkDir(root, func(path string, entry fs.DirEntry, err error) error {
			if err != nil || entry.IsDir() || !slices.Contains([]string{".go", ".lua", ".ts"}, filepath.Ext(path)) {
				return err
			}
			source, err := os.ReadFile(path)
			if publishes.Match(source) {
				t.Errorf("%s publishes in a script", path)
			}
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
	}
}

func TestIDsCannotPassForOtherNames(t *testing.T) {
	if got, want := In(Exec, "prod", []string{"op_1798459200000_agt_a_tpc_1_go_0123456789abcdef"}, "head"), "agent:exec:v1:prod:{op_1798459200000_agt_a_tpc_1_go_0123456789abcdef}:head"; got != want {
		t.Fatalf("got %s, want %s", got, want)
	}
	if got, want := Of(Context, "prod", "user_1", "msg_1"), "agent:context:prod:user_1:msg_1"; got != want {
		t.Fatalf("got %s, want %s", got, want)
	}
	seen := map[string]string{}
	for _, owner := range [][]string{{"u", "w", "d"}, {"u", "w:d", ""}, {"u:w", "d", ""}, {"u", "", "w:d"}, {"u", "w", "d}:x"}, {"u", "w", "d}"}, {"u", "w", "{d"}, {"u", "w", "%7Bd"}, {"u", "w", "d "}, {"u", "w", "d+"}} {
		name := In(Device, "prod", owner, "x")
		if other, found := seen[name]; found {
			t.Errorf("%q and %s have the same key %s", owner, other, name)
		}
		seen[name] = strings.Join(owner, "|")
		if strings.Count(name, "{") != 1 || strings.Count(name, "}") != 1 {
			t.Errorf("%s has more than one hash tag", name)
		}
	}
}
