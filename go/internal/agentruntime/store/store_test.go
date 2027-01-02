package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/lobehub/lobehub/go/pkg/testdb"
)

// open gives every test its own database.
func open(t *testing.T) *Store {
	t.Helper()
	return New(testdb.Open(t, "grants.sql", "lobehub_agent_runtime").Service(t))
}

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// owned runs a statement as the owner of the tables, not as a worker.
func (s *Store) owned(t *testing.T, run func(pgx.Tx) error) {
	t.Helper()
	check(t, pgx.BeginFunc(t.Context(), s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(t.Context(), "SET LOCAL ROLE NONE"); err != nil {
			return err
		}
		return run(tx)
	}))
}

func (s *Store) exec(t *testing.T, sql string, args ...any) {
	t.Helper()
	s.owned(t, func(tx pgx.Tx) error { _, err := tx.Exec(t.Context(), sql, args...); return err })
}

// read returns one value as JSON, so a test can compare any column.
func (s *Store) read(t *testing.T, sql string, args ...any) string {
	t.Helper()
	var out *string
	s.owned(t, func(tx pgx.Tx) error {
		return tx.QueryRow(t.Context(), "SELECT to_jsonb(("+sql+"))::text", args...).Scan(&out)
	})
	if out == nil {
		return "null"
	}
	return *out
}

func same(t *testing.T, got, want string) {
	t.Helper()
	var a, b any
	check(t, json.Unmarshal([]byte(got), &a))
	check(t, json.Unmarshal([]byte(want), &b))
	x, _ := json.Marshal(a)
	y, _ := json.Marshal(b)
	if string(x) != string(y) {
		t.Fatalf("got  %s\nwant %s", x, y)
	}
}

const started = "2026-01-02T03:04:05.000Z"

// seed adds an accepted turn: a question, its empty answer and the operation.
func (s *Store) seed(t *testing.T) {
	t.Helper()
	s.exec(t, `INSERT INTO users (id) VALUES ('u')`)
	s.exec(t, `INSERT INTO topics (id, user_id, status, metadata) VALUES ('tpc', 'u', 'running',
		'{"keep":1,"runningOperation":{"operationId":"op"},"turnBranch":{"id":"b","activeTurnId":"op","generation":1,"historyRev":4,"tailMessageId":"old"}}')`)
	s.exec(t, `INSERT INTO messages (id, role, content, user_id, topic_id) VALUES ('q', 'user', 'hi', 'u', 'tpc'), ('a1', 'assistant', '...', 'u', 'tpc')`)
	s.exec(t, `INSERT INTO agent_operations (id, user_id, topic_id, status, started_at, metadata) VALUES ('op', 'u', 'tpc', 'running', $1, '{"turn":{"generation":1,"causeId":"cause"}}')`, started)
}

func (s *Store) claim(t *testing.T, epoch int64) Turn {
	t.Helper()
	turn, err := s.Claim(t.Context(), "op", epoch)
	check(t, err)
	return turn
}

func TestAnOlderWorkerCannotWrite(t *testing.T) {
	s := open(t)
	s.seed(t)
	first := s.claim(t, 1)
	second := s.claim(t, 2)
	if _, err := s.Claim(t.Context(), "op", 1); !errors.Is(err, ErrFenced) {
		t.Fatalf("an older claim returned %v", err)
	}
	content := "from the old worker"
	writes := map[string]error{
		"answer":    s.SaveAnswer(t.Context(), first, Answer{ID: "a1", Content: &content}, &Progress{}),
		"tools":     s.OpenTools(t.Context(), first, "a1", []NewTool{{ID: "t1"}}),
		"result":    s.FinishTool(t.Context(), first, ToolOutcome{ID: "t1"}, Progress{}),
		"park":      s.Park(t.Context(), first, "waiting_for_human", time.Now(), Totals{}),
		"finish":    s.ends(t.Context(), first, End{Status: "done", At: time.Now()}, 0),
		"heartbeat": s.Heartbeat(t.Context(), first),
	}
	for name, err := range writes {
		if !errors.Is(err, ErrFenced) {
			t.Errorf("%s: %v", name, err)
		}
	}
	same(t, s.read(t, `SELECT content FROM messages WHERE id = 'a1'`), `"..."`)
	check(t, s.Heartbeat(t.Context(), second))
}

// ends is Finish, and also fails when the revision is not the wanted one.
func (s *Store) ends(ctx context.Context, t Turn, end End, want int64) error {
	rev, err := s.Finish(ctx, t, end)
	if err == nil && rev != want {
		err = fmt.Errorf("the history is at %d, want %d", rev, want)
	}
	return err
}

func TestToolTurnEndsOnceWithItsRows(t *testing.T) {
	s := open(t)
	s.seed(t)
	turn := s.claim(t, 1)
	ctx := t.Context()
	content := "looking"
	tools := json.RawMessage(`[{"id":"c1","apiName":"read","arguments":"{}"}]`)
	usage := json.RawMessage(`{"totalInputTokens":10,"totalOutputTokens":5,"totalTokens":15,"cost":0.25}`)
	answer := Answer{ID: "a1", Content: &content, Tools: tools, Usage: usage, Metadata: json.RawMessage(`{"performance":{"duration":7}}`), Model: "m", Provider: "p"}
	first := Progress{Steps: 1, LLMCalls: 1, Cost: 0.25, InputTokens: 10, OutputTokens: 5, TotalTokens: 15}
	// Every write is made twice, as a worker does that lost the reply.
	for range 2 {
		check(t, s.SaveAnswer(ctx, turn, answer, &first))
		check(t, s.OpenTools(ctx, turn, "a1", []NewTool{{ID: "t1", CallID: "c1", Identifier: "files", APIName: strings.Repeat("😀", 200), Arguments: "{}", Type: "builtin", Metadata: json.RawMessage(`{"operationId":"op"}`)}}))
	}
	same(t, s.read(t, `SELECT cost FROM topics WHERE id = 'tpc'`), `{"currency":"USD","total":0.25,"llm":{"currency":"USD","total":0.25,"byModel":[{"id":"p/m","model":"m","provider":"p","totalCost":0.25,"usage":{"cost":0.25,"totalInputTokens":10,"totalOutputTokens":5,"totalTokens":15}}]},"tools":{"byTool":[],"currency":"USD","total":0}}`)
	same(t, s.read(t, `SELECT length(api_name) FROM message_plugins WHERE id = 't1'`), `127`)

	// The tool stored state on its own row while it ran.
	s.exec(t, `UPDATE message_plugins SET state = '{"own":1,"both":"tool"}' WHERE id = 't1'`)
	next := NewAnswer{ID: "a2", ParentID: "t1", Model: "m", Provider: "p"}
	for range 2 {
		check(t, s.FinishTool(ctx, turn, ToolOutcome{ID: "t1", Content: "a\x00e9\x00b", State: json.RawMessage(`{"both":"result","text":"x\u0000y"}`)}, Progress{Steps: 2}))
		check(t, s.OpenAnswer(ctx, turn, next, &Progress{Steps: 2, ToolCalls: 1}))
	}
	same(t, s.read(t, `SELECT content FROM messages WHERE id = 't1'`), `"aéb"`)
	same(t, s.read(t, `SELECT state FROM message_plugins WHERE id = 't1'`), `{"own":1,"both":"result","text":"xy"}`)
	same(t, s.read(t, `SELECT parent_id FROM messages WHERE id = 'a2'`), `"t1"`)

	s.exec(t, `INSERT INTO agent_operations (id, user_id, topic_id, status, parent_operation_id, llm_calls, total_cost, total_tokens) VALUES ('child', 'u', 'tpc', 'done', 'op', 3, 1.5, 100)`)
	done := "found"
	end := End{
		Totals:   Totals{Progress: Progress{Steps: 3, LLMCalls: 2, ToolCalls: 1, Cost: 0.5, TotalTokens: 30}, UsageDetail: json.RawMessage(`{"tools":{"byTool":[{"name":"files/read","calls":1,"errors":0,"totalTimeMs":9}],"totalCalls":1,"totalTimeMs":9}}`), CostDetail: json.RawMessage(`{"llm":{},"total":0.5}`)},
		CommitID: "commit", Status: "done", CompletionReason: "done", At: turn.StartedAt.Add(1500 * time.Millisecond),
		Answer: &Answer{ID: "a2", Content: &done}, TailID: "a2",
	}
	for range 2 {
		check(t, s.ends(ctx, turn, end, 5))
	}
	same(t, s.read(t, `SELECT jsonb_build_object('s', status, 'c', llm_calls, 'cost', total_cost, 't', total_tokens, 'ms', processing_time_ms, 'turn', metadata -> 'turn') FROM agent_operations WHERE id = 'op'`),
		`{"s":"done","c":5,"cost":2.0,"t":130,"ms":1500,"turn":{"generation":1,"causeId":"cause","epoch":1,"commitId":"commit","finishReason":"","committedRev":5}}`)
	same(t, s.read(t, `SELECT jsonb_build_object('s', status, 'm', metadata, 'tools', usage #> '{tools,totalCalls}') FROM topics`),
		`{"s":"unread","tools":1,"m":{"keep":1,"runningOperation":null,"lastSettledOperationId":"op","turnBranch":{"id":"b","activeTurnId":null,"generation":1,"historyRev":5,"tailMessageId":"a2"}}}`)
	same(t, s.read(t, `SELECT content FROM messages WHERE id = 'a2'`), `"found"`)

	end.CommitID = "another"
	var ended *EndedError
	if _, err := s.Finish(ctx, turn, end); !errors.As(err, &ended) || ended.CommitID != "commit" || ended.HistoryRev != 5 {
		t.Fatalf("a second commit returned %v", err)
	}
	if _, err := s.Claim(ctx, "op", 9); !errors.As(err, &ended) {
		t.Fatalf("claiming an ended turn returned %v", err)
	}
}

func TestWaitingTurnKeepsItsTopicAndResumes(t *testing.T) {
	s := open(t)
	s.seed(t)
	turn := s.claim(t, 1)
	ctx := t.Context()
	card := NewTool{ID: "t1", CallID: "c1", Identifier: "shell", APIName: "run", Arguments: `{"a":1}`, Intervention: json.RawMessage(`{"status":"pending","batchId":"x"}`)}
	s.exec(t, `UPDATE messages SET tools = '[{"id":"c0","arguments":"{}"},{"id":"c1","arguments":"{\"a\":1}"}]' WHERE id = 'a1'`)
	for range 2 {
		check(t, s.OpenTools(ctx, turn, "a1", []NewTool{card}))
	}
	check(t, s.Park(ctx, turn, "waiting_for_human", turn.StartedAt.Add(time.Second), Totals{Progress: Progress{Steps: 1}}))
	same(t, s.read(t, `SELECT jsonb_build_object('s', status, 'r', completion_reason, 'at', completed_at) FROM agent_operations`), `{"s":"waiting_for_human","r":"waiting_for_human","at":null}`)
	same(t, s.read(t, `SELECT metadata #> '{runningOperation,operationId}' FROM topics`), `"op"`)

	turn = s.claim(t, 2)
	same(t, s.read(t, `SELECT jsonb_build_object('s', status, 'r', completion_reason) FROM agent_operations`), `{"s":"running","r":null}`)
	edited := `{"a":2}`
	decision := Decision{MessageID: "t1", Intervention: json.RawMessage(`{"status":"approved"}`), Arguments: &edited, CallID: "c1", AnswerID: "a1"}
	for range 2 {
		check(t, s.Decide(ctx, turn, decision))
	}
	same(t, s.read(t, `SELECT jsonb_build_object('i', intervention, 'a', arguments) FROM message_plugins`), `{"i":{"status":"approved","batchId":"x"},"a":"{\"a\":2}"}`)
	same(t, s.read(t, `SELECT tools FROM messages WHERE id = 'a1'`), `[{"id":"c0","arguments":"{}"},{"id":"c1","arguments":"{\"a\":2}"}]`)
}

func TestSummariesMoveTheirMessages(t *testing.T) {
	s := open(t)
	s.seed(t)
	turn := s.claim(t, 1)
	ctx := t.Context()
	s.exec(t, `UPDATE messages SET created_at = '2026-01-01T00:00:00Z'`)
	group := Group{ID: "g1", MessageIDs: []string{"q", "a1"}, Details: json.RawMessage(`{"originalTokenCount":9}`)}
	for range 2 {
		check(t, s.OpenGroup(ctx, turn, group))
	}
	check(t, s.FinishGroup(ctx, turn, "g1", "first", nil))
	s.exec(t, `INSERT INTO messages (id, role, user_id, topic_id) VALUES ('q2', 'user', 'u', 'tpc')`)
	check(t, s.OpenGroup(ctx, turn, Group{ID: "g2", MessageIDs: []string{"q2"}, SourceIDs: []string{"g1"}}))
	for range 2 {
		check(t, s.FinishGroup(ctx, turn, "g2", "second", []string{"g1"}))
	}
	same(t, s.read(t, `SELECT jsonb_agg(message_group_id) FROM messages`), `["g2","g2","g2"]`)
	same(t, s.read(t, `SELECT jsonb_agg(content) FROM message_groups`), `["second"]`)

	if err := s.OpenGroup(ctx, turn, Group{ID: "g3", MessageIDs: []string{"q2"}}); !errors.Is(err, ErrGone) {
		t.Fatalf("summarizing a message twice returned %v", err)
	}
	check(t, s.DropGroup(ctx, turn, "g2"))
	same(t, s.read(t, `SELECT jsonb_agg(message_group_id) FROM messages`), `[null,null,null]`)
}

func TestIsolatedRunSettlesItsThread(t *testing.T) {
	s := open(t)
	s.seed(t)
	s.exec(t, `INSERT INTO threads (id, type, topic_id, user_id, status, metadata) VALUES ('th', 'isolation', 'tpc', 'u', 'processing',
		'{"operationId":"op","startedAt":"2026-01-02T03:04:05.000Z","runUsageBaseline":{"totalTokens":100},"turnBranch":{"activeTurnId":"op","historyRev":0}}')`)
	s.exec(t, `UPDATE agent_operations SET thread_id = 'th'`)
	turn := s.claim(t, 1)
	check(t, s.ends(t.Context(), turn, End{Totals: Totals{Progress: Progress{LLMCalls: 2, TotalTokens: 5}}, CommitID: "c", Status: "error", At: turn.StartedAt.Add(time.Second)}, 1))
	same(t, s.read(t, `SELECT jsonb_build_object('s', status, 'm', metadata) FROM threads`), `{"s":"failed","m":{"operationId":"op","startedAt":"2026-01-02T03:04:05.000Z","completedAt":"2026-01-02T03:04:06.000Z","duration":1000,"totalCost":0,"totalLlmCalls":2,"totalSteps":2,"totalTokens":105,"totalToolCalls":0,"runUsageBaseline":{"totalTokens":100},"turnBranch":{"activeTurnId":null,"historyRev":1,"tailMessageId":null}}}`)
	// The main conversation belongs to another turn.
	same(t, s.read(t, `SELECT status FROM topics`), `"running"`)
}

func TestDeletedRecordsEndTheWrite(t *testing.T) {
	s := open(t)
	s.seed(t)
	turn := s.claim(t, 1)
	s.exec(t, `DELETE FROM messages WHERE id = 'a1'`)
	content := "x"
	if err := s.SaveAnswer(t.Context(), turn, Answer{ID: "a1", Content: &content}, &Progress{}); !errors.Is(err, ErrGone) {
		t.Fatalf("saving a deleted answer returned %v", err)
	}
	s.exec(t, `DELETE FROM agent_operations`)
	if _, err := s.Claim(t.Context(), "op", 2); !errors.Is(err, ErrGone) {
		t.Fatalf("claiming a deleted turn returned %v", err)
	}
}

func TestWhatBecameOfATurn(t *testing.T) {
	s := open(t)
	s.seed(t)
	ids := []string{"op", "gone"}
	over := func(want string) {
		t.Helper()
		got, err := s.Over(t.Context(), ids)
		check(t, err)
		if strings.Join(got, " ") != want {
			t.Fatalf("%q", got)
		}
	}
	path := func(want string) {
		t.Helper()
		if got, err := s.TracePath(t.Context(), "op"); err != nil || got != want {
			t.Fatalf("%q %v", got, err)
		}
	}
	s.exec(t, `UPDATE agent_operations SET trace_s3_key = 'path', status = 'waiting_for_human'`)
	over("gone")
	path("")
	turn := s.claim(t, 1)
	s.exec(t, `UPDATE agent_operations SET status = 'done'`)
	over("op gone")
	path("path")
	s.exec(t, `UPDATE agent_operations SET status = 'running'`)
	s.exec(t, `DELETE FROM topics`)
	over("op gone")
	path("")
	// The operation still gets its end, and only one.
	end := End{Status: "error", CompletionReason: "error", CommitID: "c1", At: time.Now(), Answer: &Answer{ID: "a1"}, Closed: []ToolOutcome{{ID: "x"}}}
	check(t, s.ends(t.Context(), turn, end, 0))
	check(t, s.ends(t.Context(), turn, end, 0))
	end.CommitID = "c2"
	var ended *EndedError
	if err := s.ends(t.Context(), turn, end, 0); !errors.As(err, &ended) || ended.Status != "error" {
		t.Fatal(err)
	}
	s.exec(t, `DELETE FROM agent_operations`)
	if err := s.ends(t.Context(), turn, end, 0); !errors.Is(err, ErrGone) {
		t.Fatal(err)
	}
	if got, err := s.TracePath(t.Context(), "op"); err != nil || got != "" {
		t.Fatal(got, err)
	}
}

// Triggers note what the search has to index again. They act as the worker, so
// its account needs their rights too.
func TestWritesReachTheSearch(t *testing.T) {
	s := open(t)
	s.seed(t)
	s.exec(t, `INSERT INTO files (id, user_id, file_type, name, size, url, ref_type) VALUES ('f', 'u', 'image/png', 'a', 1, 'a', 'message')`)
	s.exec(t, `INSERT INTO messages (id, role, content, user_id, topic_id) VALUES ('empty', 'assistant', '...', 'u', 'tpc')`)
	turn, ctx, content := s.claim(t, 1), t.Context(), "found"
	for _, step := range []struct {
		name  string
		write func() error
		want  string
	}{
		{"insert", func() error {
			return s.AddUserMessages(ctx, turn, []UserMessage{{ID: "q2", ParentID: "a1", Content: "more"}})
		}, `{"messages q2":10}`},
		{"update", func() error {
			return s.SaveAnswer(ctx, turn, Answer{ID: "a1", Content: &content, Files: []string{"f"}}, &Progress{})
		}, `{"messages a1":10,"files f":10}`},
		{"delete", func() error { return s.DropAnswer(ctx, turn, "empty") }, `{"messages empty":0}`},
		{"finish", func() error {
			return s.ends(ctx, turn, End{CommitID: "c", Status: "done", At: time.Now(), TailID: "a1"}, 5)
		}, `{"topics tpc":10}`},
	} {
		// Every row is there already, in the state of one that was given up.
		s.exec(t, `UPDATE fts_search_sync_outbox SET attempts = 9, dead_at = now(), last_error = 'x', locked_until = now(), priority = 20`)
		if err := step.write(); err != nil {
			t.Fatalf("%s: %v", step.name, err)
		}
		got := s.read(t, `SELECT jsonb_object_agg(entity || ' ' || document_id, priority) FROM fts_search_sync_outbox WHERE dead_at IS NULL AND attempts = 0`)
		same(t, got, step.want)
	}
}
