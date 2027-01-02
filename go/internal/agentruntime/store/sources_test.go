package store

import (
	"compress/gzip"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store/db"
)

// sourceCases are what LobeHub Server answered for many people about everything that can decide.
// apps/server/src/services/contextReplay/bothEngines writes them, and checks them against its rules.
type sourceCases struct {
	Answers []struct {
		AgentID, Name, UserID, WorkspaceID string
		Held                               map[string][]string
		Readable                           []string
	}
	Deleted, Left, Named, Sources []string
	Tables                        []struct {
		Table   string
		Columns []string
		Rows    [][]any
	}
}

func readSourceCases(t *testing.T) (cases sourceCases) {
	t.Helper()
	file, err := os.Open("../../../../apps/server/src/modules/AgentRuntime/__tests__/bothEngines/access/sources.json.gz")
	check(t, err)
	defer file.Close()
	unzipped, err := gzip.NewReader(file)
	check(t, err)
	check(t, json.NewDecoder(unzipped).Decode(&cases))
	if len(cases.Answers) < 10 || len(cases.Sources) < 1000 || len(cases.Left) == 0 {
		t.Fatal("there are too few cases")
	}
	return cases
}

func (s *Store) fillSources(t *testing.T, cases sourceCases) {
	t.Helper()
	for _, table := range cases.Tables {
		rows := make([]map[string]any, len(table.Rows))
		for i, values := range table.Rows {
			rows[i] = map[string]any{}
			for at, column := range table.Columns {
				rows[i][column] = values[at]
			}
		}
		s.fill(t, []string{table.Table}, map[string][]map[string]any{table.Table: rows})
	}
}

func (c sourceCases) reader(at int) Reader {
	return Reader{UserID: c.Answers[at].UserID, WorkspaceID: c.Answers[at].WorkspaceID, AgentID: c.Answers[at].AgentID}
}

func TestSourcesAreJudgedAsByLobeHub(t *testing.T) {
	s, cases := open(t), readSourceCases(t)
	s.fillSources(t, cases)
	for at, c := range cases.Answers {
		t.Run(c.Name, func(t *testing.T) {
			got := s.JudgeSources(t.Context(), cases.reader(at), cases.Sources)
			if got.Failed {
				t.Error("the database did not answer")
			}
			may, left := setOf(c.Readable), setOf(cases.Left)
			var lost, unknown []string
			for _, source := range cases.Sources {
				switch {
				case !left[source] && !may[source]:
					lost = append(lost, source)
				case left[source] && c.WorkspaceID == "team":
					unknown = append(unknown, source)
				case left[source]:
					// A topic of another workspace is out of reach for everybody.
					lost = append(lost, source)
				}
			}
			sameSources(t, "lost", lost, got.Lost)
			sameSources(t, "left to LobeHub Server", unknown, got.Unknown)

			held, err := s.HeldDocuments(t.Context(), cases.reader(at), cases.Named)
			check(t, err)
			for id := range held {
				slices.Sort(held[id])
			}
			if !maps.EqualFunc(held, c.Held, slices.Equal) {
				t.Errorf("held documents are %v\nwant %v", held, c.Held)
			}
		})
	}
	deleted, err := s.DeletedSources(t.Context(), cases.Sources)
	check(t, err)
	sameSources(t, "deleted", cases.Deleted, deleted)
}

func sameSources(t *testing.T, what string, want, got []string) {
	t.Helper()
	if slices.Equal(want, got) {
		return
	}
	a, b := setOf(want), setOf(got)
	var out []string
	for _, id := range want {
		if !b[id] {
			out = append(out, "missing "+id)
		}
	}
	for _, id := range got {
		if !a[id] {
			out = append(out, "wrong "+id)
		}
	}
	t.Errorf("%s: %d differ\n%s", what, len(out), strings.Join(out[:min(len(out), 20)], "\n"))
}

// Each kind is asked for by itself, so that a missing right changes nothing for the others.
func TestAKindOfSourceThatCannotBeReadIsLeftToLobeHub(t *testing.T) {
	s, cases := open(t), readSourceCases(t)
	s.fillSources(t, cases)
	at := slices.IndexFunc(cases.Answers, func(c struct {
		AgentID, Name, UserID, WorkspaceID string
		Held                               map[string][]string
		Readable                           []string
	}) bool {
		return c.UserID == "me" && c.WorkspaceID == "team"
	})
	by := cases.reader(at)
	whole := s.JudgeSources(t.Context(), by, cases.Sources)
	lost := setOf(whole.Lost)
	for _, c := range []struct {
		tables string
		kinds  []string
		// some of the kind can be known without the table.
		some string
	}{
		{"documents", []string{"document", "document-read"}, ""},
		{"agent_documents", []string{"document", "document-read"}, ""},
		{"projects", []string{"project", "goal"}, ""},
		{"goals", []string{"goal"}, ""},
		{"tasks", []string{"task"}, ""},
		{"knowledge_bases", []string{"knowledgeBase"}, ""},
		{"files", []string{"file"}, "document-read"},
		{"workspace_members", nil, "document-read knowledgeBase topic"},
		{"resource_permissions", []string{"knowledgeBase", "topic"}, "document-read"},
	} {
		t.Run(c.tables, func(t *testing.T) {
			s := New(s.pool)
			for _, right := range readRights(t, s, c.tables) {
				s.exec(t, fmt.Sprintf(`REVOKE %s ON %s FROM lobehub_agent_runtime`, right, c.tables))
				defer s.exec(t, fmt.Sprintf(`GRANT %s ON %s TO lobehub_agent_runtime`, right, c.tables))
			}
			got := s.JudgeSources(t.Context(), by, cases.Sources)
			if !got.Failed {
				t.Error("nobody is told that the database did not answer")
			}
			gone, unknown, counts := setOf(got.Lost), setOf(got.Unknown), map[string]int{}
			for _, source := range cases.Sources {
				kind, id, _ := strings.Cut(source, ":")
				switch whole := slices.Contains(c.kinds, kind); {
				case unknown[source]:
					counts[kind]++
					if !whole && !strings.Contains(c.some, kind) && !slices.Contains(cases.Left, source) {
						t.Fatalf("%s is not known either", source)
					}
				case whole && !(kind == "document-read" && isUUID(id) && strings.ToLower(id) != id):
					t.Fatalf("%s was judged without its table", source)
				case gone[source] != lost[source]:
					t.Fatalf("%s is judged differently now", source)
				}
			}
			for _, kind := range append(strings.Fields(c.some), c.kinds...) {
				if counts[kind] == 0 {
					t.Errorf("every %s is known", kind)
				}
			}
		})
	}
}

// Every attempt without the right is an error in the log of the database.
func TestAMissingRightIsNotTriedForEveryRequest(t *testing.T) {
	s := open(t)
	by, tasks := Reader{UserID: "me", AgentID: "agt"}, []string{"task:a", "skill:b"}
	known := func() bool { return !s.JudgeSources(t.Context(), by, tasks).Failed }
	rights := readRights(t, s, "tasks")
	for _, right := range rights {
		s.exec(t, fmt.Sprintf(`REVOKE %s ON tasks FROM lobehub_agent_runtime`, right))
	}
	if known() {
		t.Fatal("tasks are judged without the right")
	}
	for _, right := range rights {
		s.exec(t, fmt.Sprintf(`GRANT %s ON tasks TO lobehub_agent_runtime`, right))
	}
	if known() {
		t.Error("the database was asked again at once")
	}
	if got := s.JudgeSources(t.Context(), by, []string{"project:a"}); got.Failed || len(got.Lost) != 1 {
		t.Errorf("another kind is judged as %+v", got)
	}
	s.lacks.sources.Store("task", time.Now().Add(-lackTime))
	if !known() {
		t.Error("a right that is there now is not used")
	}
}

// readRights are the rights to read a table, with their columns.
func readRights(t *testing.T, s *Store, table string) []string {
	t.Helper()
	var out []string
	check(t, json.Unmarshal([]byte(s.read(t, `SELECT coalesce(jsonb_agg(r), '[]') FROM (
		SELECT 'SELECT' AS r FROM information_schema.role_table_grants WHERE grantee = 'lobehub_agent_runtime' AND table_name = $1 AND privilege_type = 'SELECT'
		UNION ALL
		SELECT 'SELECT (' || string_agg(column_name, ', ') || ')' FROM information_schema.role_column_grants
		WHERE grantee = 'lobehub_agent_runtime' AND table_name = $1 AND privilege_type = 'SELECT'
			AND NOT EXISTS (SELECT 1 FROM information_schema.role_table_grants WHERE grantee = 'lobehub_agent_runtime' AND table_name = $1 AND privilege_type = 'SELECT')
		HAVING count(*) > 0) x`, table)), &out))
	if len(out) == 0 {
		t.Fatalf("nothing of %s may be read", table)
	}
	return out
}

func TestSourcesOnlyLobeHubKnows(t *testing.T) {
	s := open(t)
	s.exec(t, `INSERT INTO users (id) VALUES ('me')`)
	s.exec(t, `INSERT INTO files (id, user_id, file_type, name, size, url) VALUES ('f', 'me', 'x', 'x', 1, 'x')`)
	ids := []string{"memory:contexts:1", "file:f", "memory-persona:abc", "file:gone", "unverified-memory:1", "channel:c", "filef", "skill:s", "", "memory:contexts:1"}
	got := s.JudgeSources(t.Context(), Reader{UserID: "me", AgentID: "a"}, ids)
	sameSources(t, "lost", []string{"file:gone"}, got.Lost)
	sameSources(t, "left to LobeHub Server", []string{"memory:contexts:1", "memory-persona:abc", "unverified-memory:1", "channel:c", "filef", "", "memory:contexts:1"}, got.Unknown)
	if got.Failed {
		t.Error("the database was not in the way")
	}

	// Nobody can tell whose documents these are.
	for name, by := range map[string]Reader{"no agent": {UserID: "me"}, "a strange workspace": {UserID: "me", AgentID: "a", WorkspaceID: " "}} {
		if got := s.JudgeSources(t.Context(), by, []string{"file:f"}); len(got.Unknown) != 1 {
			t.Errorf("%s: %+v", name, got)
		}
		if _, err := s.HeldDocuments(t.Context(), by, []string{"docs_1"}); err == nil {
			t.Errorf("%s: held documents are known", name)
		}
	}

	// A database that does not answer judges nothing.
	s.pool.Close()
	got = s.JudgeSources(t.Context(), Reader{UserID: "me", AgentID: "a"}, ids)
	if !got.Failed || len(got.Lost) > 0 || !slices.Contains(got.Unknown, "file:f") {
		t.Errorf("without a database: %+v", got)
	}
	if _, err := s.HeldDocuments(t.Context(), Reader{UserID: "me", AgentID: "a"}, []string{"docs_1"}); err == nil {
		t.Error("without a database: held documents are known")
	}
	if _, err := s.DeletedSources(t.Context(), []string{"knowledgeBase:k"}); err == nil {
		t.Error("without a database: deleted libraries are known")
	}
}

// Each permission of the deployment counts by itself. The shared cases have one of them turned off.
func TestWhatADeploymentGrantsAMember(t *testing.T) {
	for code, want := range map[string]string{
		"document:read:all": "read document", "document:read:owner": "read document", "agent:read:all": "read agent", "agent:read:owner": "read agent",
		"ai_model:invoke:all": "invoke", "ai_model:invoke:owner": "invoke",
		"document:update:all": "document", "agent:update:all": "agent", "knowledge_base:update:all": "knowledgeBase",
	} {
		m := newMember(db.ReadMemberRow{Role: "guest", Codes: []string{code}})
		var may []string
		for _, rights := range []map[string]bool{m.can, m.curates} {
			for name, yes := range rights {
				if yes {
					may = append(may, name)
				}
			}
		}
		if !slices.Equal(may, []string{want}) {
			t.Errorf("%s gives %v", code, may)
		}
	}
}
