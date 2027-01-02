package store

import (
	"cmp"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/internal/agentruntime/store/db"
	"github.com/lobehub/lobehub/go/pkg/contextengine"
	"github.com/lobehub/lobehub/go/pkg/js"
)

// sourceCases are what LobeHub Server answered for many people about everything that can decide.
// apps/server/src/services/contextReplay/bothEngines writes them, and checks them against its rules.
type sourceCases struct {
	Answers                 []sourceAnswer
	Deleted, Named, Sources []string
	Tables                  []sourceTable
}

type sourceAnswer struct {
	AgentID, Name, TopicID, UserID, WorkspaceID string
	Held                                        map[string][]string
	Readable                                    []string
	ShareVisitor                                *struct {
		AgentID, ShareID, VisitorUserID string
		AllowReadMemory                 bool
	}
}

type sourceTable struct {
	Table   string
	Columns []string
	Rows    [][]any
}

// readCases reads answers of LobeHub Server.
func readCases(t *testing.T, name string, into any) {
	t.Helper()
	file, err := os.Open("../../../../apps/server/src/modules/AgentRuntime/__tests__/bothEngines/access/" + name + ".json.gz")
	check(t, err)
	defer file.Close()
	unzipped, err := gzip.NewReader(file)
	check(t, err)
	check(t, json.NewDecoder(unzipped).Decode(into))
}

func readSourceCases(t *testing.T) (cases sourceCases) {
	t.Helper()
	readCases(t, "sources", &cases)
	if len(cases.Answers) < 35 || len(cases.Sources) < 1000 {
		t.Fatal("there are too few cases")
	}
	return cases
}

func (s *Store) fillSources(t *testing.T, tables []sourceTable) {
	t.Helper()
	for _, table := range tables {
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

func (a sourceAnswer) reader() Reader {
	by := Reader{UserID: a.UserID, WorkspaceID: a.WorkspaceID, AgentID: a.AgentID, TopicID: a.TopicID}
	if v := a.ShareVisitor; v != nil {
		by.Visitor = &Visitor{UserID: v.VisitorUserID, ShareID: v.ShareID, AgentID: v.AgentID, ReadsMemory: v.AllowReadMemory}
	}
	return by
}

func TestSourcesAreJudgedAsByLobeHub(t *testing.T) {
	s, cases := open(t), readSourceCases(t)
	s.fillSources(t, cases.Tables)
	for _, c := range cases.Answers {
		t.Run(c.Name, func(t *testing.T) {
			got := s.JudgeSources(t.Context(), c.reader(), cases.Sources)
			check(t, got.Err)
			may := setOf(c.Readable)
			sameSources(t, "lost", slices.DeleteFunc(slices.Clone(cases.Sources), func(source string) bool { return may[source] }), got.Lost)
			sameSources(t, "open", nil, got.Open)

			held, err := s.HeldDocuments(t.Context(), c.reader(), cases.Named)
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

func TestUnusedDocumentsAreFoundAsByLobeHub(t *testing.T) {
	var cases struct {
		Cases []struct {
			sourceAnswer
			Snapshots map[string]json.RawMessage
			Unused    *[]string
		}
		Tables []sourceTable
	}
	readCases(t, "unusedSources", &cases)
	s := open(t)
	s.fillSources(t, cases.Tables)
	if len(cases.Cases) < 30 {
		t.Fatal("there are too few cases")
	}
	for _, c := range cases.Cases {
		t.Run(c.Name, func(t *testing.T) {
			var snapshots []*js.Object
			for _, text := range c.Snapshots {
				value, err := js.Parse(string(text))
				check(t, err)
				snapshots = append(snapshots, js.AsObject(value))
			}
			answers, bindings, shown, long := contextengine.UnseenDocuments(snapshots)
			var unused []string
			known := false
			if long {
				var err error
				unused, known, err = s.UnusedDocuments(t.Context(), c.reader(), Snapshots{Answers: answers, Bindings: bindings, Shown: shown})
				check(t, err)
			}
			if known != (c.Unused != nil) {
				t.Fatalf("it can be told: %v", known)
			}
			if !known {
				return
			}
			for i, id := range unused {
				unused[i] = "document:" + id
			}
			slices.Sort(unused)
			sameSources(t, "unused", *c.Unused, unused)
			for _, snapshot := range snapshots {
				if !contextengine.ListsAllDocuments(snapshot) {
					continue
				}
				short := contextengine.WithoutDocuments(snapshot, setOf(bindingsOf(*c.Unused)))
				sources, _ := js.AsArray(short.Get("sourceIds"))
				before, _ := js.AsArray(snapshot.Get("sourceIds"))
				if kept := slices.DeleteFunc(slices.Clone(before), func(source any) bool { return slices.Contains(*c.Unused, js.AsString(source)) }); !slices.Equal(kept, sources) {
					t.Errorf("the snapshot keeps %d sources, want %d", len(sources), len(kept))
				}
			}
		})
	}
}

func bindingsOf(sources []string) []string {
	out := make([]string, len(sources))
	for i, source := range sources {
		out[i] = strings.TrimPrefix(source, "document:")
	}
	return out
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

// Each kind is asked for by itself, so that only those that failed are asked again.
func TestAKindOfSourceThatCannotBeReadStaysOpen(t *testing.T) {
	s, cases := open(t), readSourceCases(t)
	s.fillSources(t, cases.Tables)
	byName := func(name string) Reader {
		return cases.Answers[slices.IndexFunc(cases.Answers, func(c sourceAnswer) bool { return c.Name == name })].reader()
	}
	for _, c := range []struct {
		tables string
		kinds  []string
		// some of the kind can be known without the table.
		some string
		by   string
	}{
		{"documents", []string{"document", "document-read"}, "", ""},
		{"agent_documents", []string{"document", "document-read"}, "", ""},
		{"projects", []string{"project", "goal"}, "", ""},
		{"goals", []string{"goal"}, "", ""},
		{"tasks", []string{"task"}, "", ""},
		{"user_memories", []string{"memory"}, "", ""},
		{"user_memories_contexts", []string{"memory"}, "", ""},
		{"user_memory_persona_documents", []string{"memory-persona"}, "", ""},
		{"knowledge_bases", []string{"knowledgeBase"}, "", ""},
		{"files", []string{"file"}, "document-read", ""},
		{"agents_to_sessions", []string{"topic"}, "", ""},
		{"workspace_members", nil, "document-read knowledgeBase topic", ""},
		{"resource_permissions", []string{"knowledgeBase", "topic"}, "document-read", ""},
		{"files", []string{"file"}, "document-read", "a visitor in the workspace"},
		{"topics", []string{"topic"}, "", "a visitor in the workspace"},
		{"workspace_members", nil, "knowledgeBase", "a visitor in the workspace"},
	} {
		t.Run(strings.TrimSpace(c.tables+" "+c.by), func(t *testing.T) {
			s := New(s.pool)
			by := byName(cmp.Or(c.by, "me in the workspace"))
			lost := setOf(s.JudgeSources(t.Context(), by, cases.Sources).Lost)
			s.exec(t, fmt.Sprintf(`REVOKE SELECT ON %s FROM lobehub_agent_runtime`, c.tables))
			defer s.exec(t, fmt.Sprintf(`GRANT SELECT ON %s TO lobehub_agent_runtime`, c.tables))
			got := s.JudgeSources(t.Context(), by, cases.Sources)
			if r := Refused(got.Err); r == nil || r.Code != "42501" || r.ForData() {
				t.Errorf("the reason is %v", got.Err)
			}
			gone, open, counts := setOf(got.Lost), setOf(got.Open), map[string]int{}
			for _, source := range cases.Sources {
				kind, id, named := kindOf(source)
				switch whole := slices.Contains(c.kinds, kind); {
				case open[source]:
					counts[kind]++
					if gone[source] {
						t.Fatalf("%s is open and lost", source)
					}
					if !whole && !slices.Contains(strings.Fields(c.some), kind) {
						t.Fatalf("%s is open too", source)
					}
				case whole && named && !(kind == "document-read" && isUUID(id) && strings.ToLower(id) != id) && !(kind == "memory" && !ofMemory(id)) && isText(id):
					t.Fatalf("%s was judged without its table", source)
				case gone[source] != lost[source]:
					t.Fatalf("%s is judged differently now", source)
				}
			}
			for _, kind := range append(strings.Fields(c.some), c.kinds...) {
				if counts[kind] == 0 {
					t.Errorf("no %s is open", kind)
				}
			}
			// Asking again about those gives the rest of the answer.
			s.exec(t, fmt.Sprintf(`GRANT SELECT ON %s TO lobehub_agent_runtime`, c.tables))
			again := New(s.pool).JudgeSources(t.Context(), by, got.Open)
			check(t, again.Err)
			both := setOf(append(got.Lost, again.Lost...))
			if !maps.Equal(both, lost) {
				t.Errorf("%d sources are lost after all, want %d", len(both), len(lost))
			}
		})
	}
}

// Every attempt without the right is an error in the log of the database.
func TestAMissingRightIsNotTriedForEveryRequest(t *testing.T) {
	s := open(t)
	by, tasks := Reader{UserID: "me", AgentID: "agt"}, []string{"task:a", "skill:b"}
	reason := func() error { return s.JudgeSources(t.Context(), by, tasks).Err }
	s.exec(t, `REVOKE SELECT ON tasks FROM lobehub_agent_runtime`)
	if !missesRight(reason()) {
		t.Fatal("tasks are judged without the right")
	}
	s.exec(t, `GRANT SELECT ON tasks TO lobehub_agent_runtime`)
	if !missesRight(reason()) {
		t.Error("the database was asked again at once")
	}
	if got := s.JudgeSources(t.Context(), by, []string{"project:a"}); got.Err != nil || len(got.Lost) != 1 {
		t.Errorf("another kind is judged as %+v", got)
	}
	last, _ := s.lacks.sources.Load("task")
	s.lacks.sources.Store("task", lack{time.Now().Add(-lackTime), last.(lack).err})
	if err := reason(); err != nil {
		t.Errorf("a right that is there now is not used: %v", err)
	}
}

// A model can write half of a character or a NUL as the ID of what it reads. The
// database refuses both, and would do so with every other source of the question.
func TestAnIDThatIsNoTextIsLostAlone(t *testing.T) {
	s, cases := open(t), readSourceCases(t)
	s.fillSources(t, cases.Tables)
	for _, c := range cases.Answers {
		for _, id := range []string{"\xed\xa0\xbd", "zero\x00"} {
			whole := s.JudgeSources(t.Context(), c.reader(), cases.Sources)
			check(t, whole.Err)
			var odd []string
			for _, kind := range []string{"document", "document-read", "file", "goal", "knowledgeBase", "project", "memory:contexts", "memory-persona", "task", "topic"} {
				odd = append(odd, kind+":"+id)
			}
			got := s.JudgeSources(t.Context(), c.reader(), append(slices.Clone(odd), cases.Sources...))
			if got.Err != nil || len(got.Open) > 0 {
				t.Fatalf("%s: %d are open, because of %v", c.Name, len(got.Open), got.Err)
			}
			sameSources(t, c.Name, append(odd, whole.Lost...), got.Lost)
		}
	}
	held, err := s.HeldDocuments(t.Context(), cases.Answers[0].reader(), []string{"docs_\xed\xa0\xbd", "file_\x00"})
	check(t, err)
	if len(held) > 0 {
		t.Errorf("held: %v", held)
	}
	gone, err := s.DeletedSources(t.Context(), []string{"knowledgeBase:\xed\xa0\xbd", "knowledgeBase:zero\x00"})
	check(t, err)
	if len(gone) != 2 {
		t.Errorf("deleted: %q", gone)
	}
}

func TestSourcesWithoutARuleAreLost(t *testing.T) {
	s := open(t)
	by := Reader{UserID: "me", AgentID: "a"}
	got := s.JudgeSources(t.Context(), by, []string{
		"channel:secret", "channel:other", "memory:dreams:secret", "memory:secret", "memory:Se-cret_1:x", "tool:t", "secret", "", "a secret:x", "memory:contexts:1", "unverified-memory:", "toolx",
	})
	check(t, got.Err)
	if want := []string{"channel", "memory:dreams", "memory:(none)", "(none)", "(malformed)"}; !slices.Equal(got.Strange, want) {
		t.Errorf("strange are %q, want %q", got.Strange, want)
	}
	sameSources(t, "open", nil, got.Open)
	if slices.Contains(got.Lost, "tool:t") || len(got.Lost) != 10 {
		t.Errorf("lost are %q", got.Lost)
	}
}

func TestADatabaseThatDoesNotAnswer(t *testing.T) {
	s := open(t)
	s.pool.Close()
	by := Reader{UserID: "me", AgentID: "a"}
	got := s.JudgeSources(t.Context(), by, []string{"file:f", "skill:s", "channel:c", "topic:t", "document:d"})
	sameSources(t, "lost", []string{"channel:c"}, got.Lost)
	sameSources(t, "open", []string{"file:f", "topic:t", "document:d"}, got.Open)
	_, held := s.HeldDocuments(t.Context(), by, []string{"docs_1"})
	_, deleted := s.DeletedSources(t.Context(), []string{"knowledgeBase:k"})
	_, _, unused := s.UnusedDocuments(t.Context(), by, Snapshots{Answers: []string{"a"}, Bindings: []string{"b"}})
	for name, err := range map[string]error{"judged": got.Err, "held": held, "deleted": deleted, "unused": unused} {
		if !Temporary(err) {
			t.Errorf("%s: %v", name, err)
		}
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

// Whatever the engine records as a source of a request must have a rule here, or
// it counts as revoked before that request is sent.
func TestEveryRecordedKindOfSourceHasARule(t *testing.T) {
	file, err := os.Open("../../../pkg/contextengine/testdata/contexts.jsonl.gz")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = file.Close() }()
	plain, err := gzip.NewReader(file)
	if err != nil {
		t.Fatal(err)
	}
	text, err := io.ReadAll(plain)
	if err != nil {
		t.Fatal(err)
	}
	kinds := map[string]bool{}
	j := &judge{}
	for _, among := range regexp.MustCompile(`"sourceIds":(\[[^\]]*\])`).FindAllSubmatch(text, -1) {
		var sources []string
		if err := json.Unmarshal(among[1], &sources); err != nil {
			t.Fatal(err)
		}
		for _, source := range sources {
			if j.about(source) == unheard {
				t.Fatalf("%s has no rule", source)
			}
			kind, _, _ := kindOf(source)
			kinds[kind] = true
		}
	}
	if len(kinds) < 13 {
		t.Errorf("only %d kinds were recorded", len(kinds))
	}
}
