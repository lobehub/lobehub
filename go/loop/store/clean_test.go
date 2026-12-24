package store

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/lobehub/lobehub/go/agent/js"
)

// What the engine goes on with is what the next turn reads from the database.
func TestKeptIsWhatTheDatabaseGivesBack(t *testing.T) {
	s := open(t)
	for _, raw := range []string{
		`{"text":"plain","list":[1,null,{"a":"b"}]}`,
		`{"text":"nul \u0000 here","list":["\u0000e9","x"]}`,
		`{"text":"half \ud83d","list":["\ude00 other half",{"deep":"\ud83d"}]}`,
		`{"text":"whole \ud83d\ude00"}`,
		`{"text":"two halves \ud83d\ud83d, wrong order \ude00\ud83d","both":"\ud83d\u0000\ude00"}`,
	} {
		value, err := js.Parse(raw)
		check(t, err)
		stored, err := cleanJSON([]byte(raw))
		check(t, err)
		same(t, string(js.Stringify(Kept(value, []byte(raw)))), s.read(t, `SELECT $1::jsonb`, string(stored)))
	}
}

// The rules are those of LobeHub's sanitizeNullBytes. PostgreSQL refuses the
// whole statement for half of a surrogate pair or a NUL.
func TestCutTextIsStored(t *testing.T) {
	s := open(t)
	for raw, want := range map[string]string{
		`{"m":"ok\ud83d"}`: `{"m":"ok\ufffd"}`,
		`{"m":"\uD83D"}`:   `{"m":"\ufffd"}`,
		`{"items":["好\ud83d","\ude00b"],"ok":"😀👨‍👩‍👧"}`: `{"items":["好\ufffd","\ufffdb"],"ok":"😀👨‍👩‍👧"}`,
		`{"m":"\ud83d\ude00"}`:              `{"m":"😀"}`,
		`{"m":"\ud83d\ud83d\ude00\ude00"}`:  `{"m":"\ufffd😀\ufffd"}`,
		`{"m":"\ud83d\ud83d"}`:              `{"m":"\ufffd\ufffd"}`,
		`{"m":"\ud83d\u0000\ude00"}`:        `{"m":"😀"}`,
		`{"m":"a\u0000b \u0000e9 \u00000"}`: `{"m":"ab é 0"}`,
		`{"cut\ud83d":{"nul\u0000":1}}`:     `{"cut\ufffd":{"nul":1}}`,
		`{"a\u0000":1,"a":2}`:               `{"a":2}`,
		// Text that spells an escape out is not one.
		`{"m":"\\ud83d \\u0000 \\\\ud83d"}`:        `{"m":"\\ud83d \\u0000 \\\\ud83d"}`,
		`{"m":"\\ud83d \\u0000","cut":"\\\ud83d"}`: `{"m":"\\ud83d \\u0000","cut":"\\\ufffd"}`,
	} {
		stored, err := cleanJSON([]byte(raw))
		if err != nil {
			t.Errorf("%s: %v", raw, err)
			continue
		}
		var got string
		if err := s.pool.QueryRow(t.Context(), `SELECT ($1::jsonb = $2::jsonb)::text || ' ' || $1::jsonb::text`, string(stored), want).Scan(&got); err != nil {
			t.Errorf("%s: %v", raw, err)
		} else if got[:4] != "true" {
			t.Errorf("%s is stored as %s, want %s", raw, got, want)
		}
	}
}

func TestAnswersNobodyWroteToAreDropped(t *testing.T) {
	s := open(t)
	s.seed(t)
	turn := s.claim(t, 1)
	s.exec(t, `INSERT INTO messages (id, role, content, user_id, topic_id) VALUES ('host', 'assistant', '...', 'u', 'tpc'), ('own', 'assistant', '', 'u', 'tpc'), ('said', 'assistant', 'yes', 'u', 'tpc')`)
	for _, id := range []string{"host", "own", "said"} {
		check(t, s.DropAnswer(t.Context(), turn, id))
	}
	same(t, s.read(t, `SELECT jsonb_agg(id) FROM messages WHERE id IN ('host', 'own', 'said')`), `["said"]`)
}

// A file belongs to the first message that shows it, unless it is part of
// something else or of somebody else.
func TestFilesBelongToTheirMessage(t *testing.T) {
	s := open(t)
	s.seed(t)
	turn := s.claim(t, 1)
	s.exec(t, `INSERT INTO users (id) VALUES ('other')`)
	s.exec(t, `INSERT INTO files (id, user_id, file_type, name, size, url, ref_type, ref_id) VALUES
		('new', 'u', 'image/png', 'a', 1, 'a', 'message', NULL), ('sent', 'u', 'image/png', 'a', 1, 'a', 'message', 'q'),
		('library', 'u', 'image/png', 'a', 1, 'a', 'library', NULL), ('old', 'u', 'image/png', 'a', 1, 'a', NULL, NULL),
		('foreign', 'other', 'image/png', 'a', 1, 'a', 'message', NULL)`)
	check(t, s.SaveAnswer(t.Context(), turn, Answer{ID: "a1", Files: []string{"new", "sent", "library", "old", "foreign"}}, &Progress{}, nil))
	same(t, s.read(t, `SELECT jsonb_agg(file_id ORDER BY file_id) FROM messages_files WHERE message_id = 'a1'`), `["library","new","old","sent"]`)
	same(t, s.read(t, `SELECT jsonb_object_agg(id, ref_id) FROM files`), `{"new":"a1","sent":"q","library":null,"old":null,"foreign":null}`)
}

// Every column a tool or a model can put cut text in.
func TestCutTextDoesNotFailAWrite(t *testing.T) {
	s := open(t)
	s.seed(t)
	turn := s.claim(t, 1)
	cut := json.RawMessage(`{"text":"ok\ud83d","list":["\u0000e9","\\ud83d"]}`)
	want := `{"text":"ok\ufffd","list":["é","\\ud83d"]}`
	half := "ok\xed\xa0\xbd"
	check(t, s.SaveAnswer(t.Context(), turn, Answer{
		ID: "a1", Content: &half, Tools: json.RawMessage(`[{"id":"call\ud83d\u0000","arguments":"\ud83d"}]`),
		Reasoning: cut, Search: cut, Usage: cut, Error: cut, Metadata: cut,
	}, &Progress{}, nil))
	check(t, s.OpenTools(t.Context(), turn, "a1", []NewTool{{
		ID: "t1", CallID: "call\xed\xa0\xbd\x00", Identifier: half, APIName: half, Arguments: half, Content: half,
		Metadata: cut, Intervention: cut, State: cut, Error: cut,
	}}))
	same(t, s.read(t, `SELECT jsonb_agg(tool_call_id = (SELECT tools -> 0 ->> 'id' FROM messages WHERE id = 'a1')) FROM message_plugins`), `[true]`)
	check(t, s.FinishTool(t.Context(), turn, ToolOutcome{
		ID: "t1", Content: half, Metadata: cut, State: cut, ReplaceState: true, Error: cut, Intervention: cut,
	}, Progress{}, &NewAnswer{ID: "a2", ParentID: "t1", Metadata: cut}))
	same(t, s.read(t, `SELECT jsonb_build_array(p.state, p.error, p.intervention, m.metadata, a.metadata) FROM message_plugins p JOIN messages m USING (id), messages a WHERE a.id = 'a2'`),
		"["+want+","+want+","+want+","+want+","+want+"]")
	check(t, s.AddUserMessages(t.Context(), turn, []UserMessage{{ID: "u2", Content: half, Metadata: cut, Editor: cut}}))
	check(t, s.Decide(t.Context(), turn, Decision{MessageID: "t1", Intervention: cut, Arguments: &half, AnswerID: "a1", CallID: "call\uFFFD"}))
	same(t, s.read(t, `SELECT jsonb_build_array(p.arguments, a.tools -> 0 -> 'arguments', a.content) FROM message_plugins p, messages a WHERE a.id = 'a1'`), `["ok\ufffd","ok\ufffd","ok\ufffd"]`)
	check(t, s.ends(t.Context(), turn, End{
		Totals: Totals{UsageDetail: cut, CostDetail: cut, Interruption: cut}, Status: "error", CompletionReason: "error",
		FinishReason: "stop\x00", Error: cut, ThreadError: cut, CommitID: "c", At: time.Now(),
		Closed: []ToolOutcome{{ID: "t1", Content: half, State: cut, Error: cut}},
	}, 5))
	same(t, s.read(t, `SELECT jsonb_build_array(error, interruption, status) FROM agent_operations WHERE id = 'op'`), "["+want+","+want+`,"error"]`)
}
